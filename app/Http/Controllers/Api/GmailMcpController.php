<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Email;
use App\Models\EmailAccount;
use App\Services\EmailAutomationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Log;

class GmailMcpController extends Controller
{
    public function __construct(private readonly EmailAutomationService $emailAutomation)
    {
    }

    public function handle(Request $request): JsonResponse
    {
        $payload = $request->validate([
            'jsonrpc' => 'nullable|string',
            'id' => 'nullable',
            'method' => 'required|string',
            'params' => 'nullable|array',
        ]);

        try {
            $result = match ($payload['method']) {
                'initialize' => $this->initialize(),
                'tools/list' => ['tools' => $this->tools()],
                'tools/call' => $this->callTool($payload['params'] ?? []),
                default => throw new \InvalidArgumentException("Unsupported MCP method: {$payload['method']}"),
            };

            return response()->json([
                'jsonrpc' => '2.0',
                'id' => $payload['id'] ?? null,
                'result' => $result,
            ]);
        } catch (\Throwable $e) {
            Log::warning('Gmail MCP request failed', [
                'user_id' => Auth::id(),
                'method' => $payload['method'],
                'error' => $e->getMessage(),
            ]);

            return response()->json([
                'jsonrpc' => '2.0',
                'id' => $payload['id'] ?? null,
                'error' => [
                    'code' => -32000,
                    'message' => $e->getMessage(),
                ],
            ], 400);
        }
    }

    private function initialize(): array
    {
        return [
            'protocolVersion' => '2025-03-26',
            'serverInfo' => [
                'name' => 'Kwati Gmail MCP',
                'version' => '1.0.0',
            ],
            'capabilities' => [
                'tools' => new \stdClass(),
            ],
        ];
    }

    private function tools(): array
    {
        return [
            [
                'name' => 'gmail_list_accounts',
                'description' => 'List Gmail accounts connected to the current user.',
                'inputSchema' => [
                    'type' => 'object',
                    'properties' => new \stdClass(),
                ],
            ],
            [
                'name' => 'gmail_sync',
                'description' => 'Sync recent Gmail messages into the workspace email store.',
                'inputSchema' => [
                    'type' => 'object',
                    'properties' => [
                        'account_id' => ['type' => 'integer'],
                        'limit' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 100],
                    ],
                ],
            ],
            [
                'name' => 'gmail_list_unread',
                'description' => 'List unread Gmail messages already synced for the current user.',
                'inputSchema' => [
                    'type' => 'object',
                    'properties' => [
                        'account_id' => ['type' => 'integer'],
                        'limit' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 50],
                    ],
                ],
            ],
            [
                'name' => 'gmail_get_email',
                'description' => 'Read one synced Gmail message by email id.',
                'inputSchema' => [
                    'type' => 'object',
                    'required' => ['email_id'],
                    'properties' => [
                        'email_id' => ['type' => 'integer'],
                    ],
                ],
            ],
            [
                'name' => 'gmail_draft_reply',
                'description' => 'Create an AI draft reply for a synced Gmail message.',
                'inputSchema' => [
                    'type' => 'object',
                    'required' => ['email_id'],
                    'properties' => [
                        'email_id' => ['type' => 'integer'],
                        'tone' => ['type' => 'string'],
                        'length' => ['type' => 'string', 'enum' => ['short', 'medium', 'long']],
                        'style' => ['type' => 'string'],
                    ],
                ],
            ],
            [
                'name' => 'gmail_send_email',
                'description' => 'Send a new email from a connected Gmail account.',
                'inputSchema' => [
                    'type' => 'object',
                    'required' => ['account_id', 'to', 'subject', 'body'],
                    'properties' => [
                        'account_id' => ['type' => 'integer'],
                        'to' => ['type' => 'array', 'items' => ['type' => 'string']],
                        'cc' => ['type' => 'array', 'items' => ['type' => 'string']],
                        'bcc' => ['type' => 'array', 'items' => ['type' => 'string']],
                        'subject' => ['type' => 'string'],
                        'body' => ['type' => 'string'],
                    ],
                ],
            ],
        ];
    }

    private function callTool(array $params): array
    {
        $name = (string) ($params['name'] ?? '');
        $arguments = $params['arguments'] ?? [];

        if (! is_array($arguments)) {
            $arguments = [];
        }

        return match ($name) {
            'gmail_list_accounts' => ['accounts' => $this->gmailAccounts()->get(['id', 'email_address', 'provider', 'is_active', 'last_synced_at'])],
            'gmail_sync' => $this->sync($arguments),
            'gmail_list_unread' => $this->listUnread($arguments),
            'gmail_get_email' => ['email' => $this->ownedEmail((int) ($arguments['email_id'] ?? 0))],
            'gmail_draft_reply' => $this->draftReply($arguments),
            'gmail_send_email' => $this->sendEmail($arguments),
            default => throw new \InvalidArgumentException("Unknown Gmail MCP tool: {$name}"),
        };
    }

    private function sync(array $arguments): array
    {
        $account = $this->ownedGmailAccount((int) ($arguments['account_id'] ?? 0));
        $result = $this->emailAutomation->syncAccount($account, (int) ($arguments['limit'] ?? 25));

        return [
            'synced_count' => $result['synced_count'],
            'processed_count' => $result['processed_count'],
            'emails' => $result['emails'],
        ];
    }

    private function listUnread(array $arguments): array
    {
        $account = $this->ownedGmailAccount((int) ($arguments['account_id'] ?? 0));
        $emails = $account->emails()
            ->where('is_read', false)
            ->latest('received_at')
            ->limit(max(1, min((int) ($arguments['limit'] ?? 10), 50)))
            ->get();

        return ['emails' => $emails];
    }

    private function draftReply(array $arguments): array
    {
        $email = $this->ownedEmail((int) ($arguments['email_id'] ?? 0));
        $response = $this->emailAutomation->draftReply($email, [
            'tone' => $arguments['tone'] ?? 'professional',
            'length' => $arguments['length'] ?? 'medium',
            'style' => $arguments['style'] ?? 'direct',
        ]);

        return ['response' => $response];
    }

    private function sendEmail(array $arguments): array
    {
        $account = $this->ownedGmailAccount((int) ($arguments['account_id'] ?? 0));
        $sent = $this->emailAutomation->sendEmail($account, [
            'to' => $arguments['to'] ?? [],
            'cc' => $arguments['cc'] ?? [],
            'bcc' => $arguments['bcc'] ?? [],
            'subject' => (string) ($arguments['subject'] ?? ''),
            'body' => (string) ($arguments['body'] ?? ''),
        ]);

        return [
            'sent' => $sent,
            'message' => $sent ? 'Email sent.' : 'Email could not be sent.',
        ];
    }

    private function ownedGmailAccount(int $accountId): EmailAccount
    {
        return $this->gmailAccounts()
            ->when($accountId > 0, fn ($query) => $query->whereKey($accountId))
            ->firstOrFail();
    }

    private function gmailAccounts()
    {
        return EmailAccount::query()
            ->where('user_id', Auth::id())
            ->where('provider', 'gmail')
            ->where('is_active', true);
    }

    private function ownedEmail(int $emailId): Email
    {
        return Email::query()
            ->whereHas('emailAccount', function ($query) {
                $query
                    ->where('user_id', Auth::id())
                    ->where('provider', 'gmail');
            })
            ->findOrFail($emailId);
    }
}
