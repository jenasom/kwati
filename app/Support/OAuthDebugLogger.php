<?php

namespace App\Support;

use Illuminate\Support\Facades\Log;

class OAuthDebugLogger
{
    public static function config(string $flow, array $config, array $envKeys = [], array $extra = []): void
    {
        if (! config('app.debug')) {
            return;
        }

        Log::debug('OAuth debug configuration', array_merge([
            'flow' => $flow,
            'config' => self::sanitize($config),
            'env' => self::environmentSnapshot($envKeys),
        ], $extra));
    }

    public static function authorizationUrl(string $flow, string $url, array $config, array $envKeys = [], array $extra = []): void
    {
        if (! config('app.debug')) {
            return;
        }

        Log::debug('OAuth debug authorization URL', array_merge([
            'flow' => $flow,
            'client_id_sent' => self::queryParam($url, 'client_id'),
            'redirect_uri_sent' => self::queryParam($url, 'redirect_uri'),
            'auth_url' => $url,
            'config' => self::sanitize($config),
            'env' => self::environmentSnapshot($envKeys),
        ], $extra));
    }

    public static function googleUserAuthConfig(): array
    {
        return [
            'client_id' => config('services.google.client_id'),
            'client_secret' => config('services.google.client_secret'),
            'redirect' => config('services.google.redirect'),
        ];
    }

    public static function gmailAutomationConfig(): array
    {
        return [
            'client_id' => config('services.email_automation.gmail.client_id'),
            'client_secret' => config('services.email_automation.gmail.client_secret'),
            'redirect_uri' => config('services.email_automation.gmail.redirect_uri'),
        ];
    }

    public static function sanitize(array $values): array
    {
        return collect($values)
            ->mapWithKeys(function ($value, string $key): array {
                if (str_contains(strtolower($key), 'secret')) {
                    return [$key => self::maskSecret($value)];
                }

                return [$key => $value];
            })
            ->all();
    }

    public static function environmentSnapshot(array $keys): array
    {
        $snapshot = [];

        foreach ($keys as $key) {
            $value = env($key);

            $snapshot[$key] = str_contains(strtolower($key), 'secret')
                ? self::maskSecret($value)
                : $value;
        }

        return $snapshot;
    }

    private static function maskSecret(mixed $value): array
    {
        $value = (string) ($value ?? '');

        return [
            'loaded' => $value !== '',
            'prefix' => $value !== '' ? substr($value, 0, 8) : null,
            'suffix' => strlen($value) > 8 ? substr($value, -4) : null,
            'length' => strlen($value),
            'sha256_12' => $value !== '' ? substr(hash('sha256', $value), 0, 12) : null,
        ];
    }

    private static function queryParam(string $url, string $key): ?string
    {
        parse_str((string) parse_url($url, PHP_URL_QUERY), $query);

        return isset($query[$key]) ? (string) $query[$key] : null;
    }
}
