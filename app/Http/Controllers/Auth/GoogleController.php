<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Models\EmailAccount;
use App\Support\AuthRedirect;
use App\Support\OAuthDebugLogger;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Str;
use Laravel\Socialite\Facades\Socialite;
use Illuminate\Http\Request;

class GoogleController extends Controller
{
    /**
     * Redirect to Google OAuth
     * Optionally include link_email=1 to enable Gmail account linking after login
     */
    public function redirectToGoogle(Request $request)
    {
        // Store link_email flag in session if provided
        if ($request->query('link_email') === '1') {
            session(['oauth_link_email' => true]);
        }

        AuthRedirect::remember($request);

        $redirect = Socialite::driver('google')
            ->scopes(['email', 'profile'])
            ->redirect();

        OAuthDebugLogger::authorizationUrl(
            'google_user_login.redirect',
            $redirect->getTargetUrl(),
            OAuthDebugLogger::googleUserAuthConfig(),
            [
                'GOOGLE_AUTH_CLIENT_ID',
                'GOOGLE_AUTH_CLIENT_SECRET',
                'GOOGLE_AUTH_REDIRECT_URI',
                'GOOGLE_CLIENT_ID',
                'GOOGLE_CLIENT_SECRET',
            ],
            [
                'request_redirect' => $request->query('redirect'),
                'link_email' => $request->query('link_email') === '1',
            ]
        );

        return $redirect;
    }

    /**
     * Handle Google OAuth callback
     * Can also link Gmail account if link_email=1 was in original redirect
     */
    public function handleGoogleCallback(Request $request)
    {
        try {
            OAuthDebugLogger::config(
                'google_user_login.callback',
                OAuthDebugLogger::googleUserAuthConfig(),
                [
                    'GOOGLE_AUTH_CLIENT_ID',
                    'GOOGLE_AUTH_CLIENT_SECRET',
                    'GOOGLE_AUTH_REDIRECT_URI',
                    'GOOGLE_CLIENT_ID',
                    'GOOGLE_CLIENT_SECRET',
                ],
                [
                    'code_present' => $request->filled('code'),
                    'error' => $request->query('error'),
                    'request_redirect' => $request->query('redirect'),
                ]
            );

            $googleUser = Socialite::driver('google')->user();

            if (!$googleUser->email) {
                throw new \Exception('Google account does not have an email address');
            }

            Log::debug('OAuth debug token exchange result', [
                'flow' => 'google_user_login.callback',
                'email' => $googleUser->email,
                'token_present' => ! empty($googleUser->token),
                'refresh_token_present' => ! empty($googleUser->refreshToken),
                'expires_in' => $googleUser->expiresIn ?? null,
            ]);

            $user = User::where('email', $googleUser->email)->first();

            if (!$user) {
                $user = User::create([
                    'name' => $googleUser->name,
                    'email' => $googleUser->email,
                    'password' => bcrypt(Str::random(16)),
                    'email_verified_at' => now(),
                ]);
                Log::info('New user created via Google OAuth', [
                    'user_id' => $user->id,
                    'email' => $user->email,
                ]);
            }

            $linkEmail = session('oauth_link_email', false);
            session()->forget('oauth_link_email');

            if ($linkEmail === true) {
                $this->linkGmailAccount($user, $googleUser);
                Log::info('Gmail account linked during Google login', [
                    'user_id' => $user->id,
                    'email_address' => $googleUser->email,
                ]);
            }

            // Issue a Sanctum token for the SPA (token-based auth, not session-based).
            $user->tokens()->whereIn('name', ['spa', 'spa:v1'])->delete();
            $token = $user->createToken('spa:v1')->plainTextToken;

            $redirectTarget = AuthRedirect::fromRequest($request) ?? '/new';

            return response()->view('auth.spa-token-handoff', [
                'token'    => $token,
                'redirect' => $redirectTarget,
            ]);

        } catch (\Exception $e) {
            Log::error('Google OAuth callback error', [
                'error' => $e->getMessage(),
                'trace' => $e->getTraceAsString(),
            ]);
            return redirect('/login')->with('error', 'Google login failed: ' . $e->getMessage());
        }
    }

    /**
     * Link Gmail account using OAuth tokens from Google login
     * This automatically creates an EmailAccount record for Gmail automation
     */
    private function linkGmailAccount(User $user, $googleUser)
    {
        try {
            // Check if Gmail is already linked
            $existingAccount = EmailAccount::where('user_id', $user->id)
                ->where('email_address', $googleUser->email)
                ->where('provider', 'gmail')
                ->first();

            if ($existingAccount) {
                Log::info('Gmail account already linked for user', [
                    'user_id' => $user->id,
                    'email_address' => $googleUser->email,
                ]);
                return;
            }

            // Get the access token and token expiry from Socialite
            $accessToken = $googleUser->token;
            $refreshToken = $googleUser->refreshToken;
            $expiresIn = $googleUser->expiresIn ?? 3600;

            // Calculate expiration time
            $expiresAt = now()->addSeconds($expiresIn);

            // Prepare credentials (encrypted)
            $credentials = [
                'access_token' => $accessToken,
                'refresh_token' => $refreshToken,
                'expires_at' => $expiresAt->toDateTimeString(),
                'token_type' => 'Bearer',
                'scope' => 'https://www.googleapis.com/auth/gmail.readonly',
            ];

            // Create EmailAccount for Gmail
            $emailAccount = EmailAccount::create([
                'user_id' => $user->id,
                'provider' => 'gmail',
                'email_address' => $googleUser->email,
                'credentials' => $credentials, // Will be encrypted by Laravel
                'settings' => [
                    'linked_via' => 'google_oauth_login',
                    'linked_at' => now()->toDateTimeString(),
                    'auto_sync' => true,
                ],
                'is_active' => true,
            ]);

            Log::info('Gmail account successfully linked via Google OAuth login', [
                'user_id' => $user->id,
                'email_account_id' => $emailAccount->id,
                'email_address' => $googleUser->email,
            ]);

            return $emailAccount;

        } catch (\Exception $e) {
            Log::error('Failed to link Gmail account', [
                'user_id' => $user->id,
                'email_address' => $googleUser->email ?? 'unknown',
                'error' => $e->getMessage(),
                'trace' => $e->getTraceAsString(),
            ]);
            // Don't throw - we still want to let user login even if linking fails
        }
    }
}
