<?php

namespace App\Services;

use GuzzleHttp\Client;
use GuzzleHttp\Exception\ClientException;
use GuzzleHttp\Exception\RequestException;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class StabilityAIVideoService
{
    private ?string $apiKey;
    private ?string $xaiApiKey;
    private Client $client;
    private Client $xaiClient;
    private string $endpoint;
    private ?string $fallbackEndpoint;
    private int $pollAttempts;
    private int $pollDelaySeconds;
    private string $xaiBaseUrl;
    private string $xaiVideoModel;
    private int $xaiPollAttempts;
    private int $xaiPollDelaySeconds;
    private bool $xaiFallbackToStability;

    public function __construct(private readonly StabilityAIImageService $imageService)
    {
        $this->apiKey = config('services.stability_ai.api_key');
        $this->endpoint = rtrim(
            (string) config('services.stability_ai.video_endpoint', 'https://api.stability.ai/v2beta/image-to-video'),
            '/'
        );
        $fallbackEndpoint = trim((string) config('services.stability_ai.video_fallback_endpoint', 'https://api.stability.ai/v2alpha/generation/image-to-video'));
        $this->fallbackEndpoint = $fallbackEndpoint !== '' ? rtrim($fallbackEndpoint, '/') : null;
        $this->pollAttempts = max(1, (int) config('services.stability_ai.video_poll_attempts', 36));
        $this->pollDelaySeconds = max(10, (int) config('services.stability_ai.video_poll_delay_seconds', 10));
        $this->xaiApiKey = config('services.grok.video_api_key') ?: config('services.grok.api_key');
        $this->xaiBaseUrl = rtrim((string) config('services.grok.video_base_url', 'https://api.x.ai/v1'), '/');
        $this->xaiVideoModel = (string) config('services.grok.video_model', 'grok-imagine-video');
        $this->xaiPollAttempts = max(1, (int) config('services.grok.video_poll_attempts', 120));
        $this->xaiPollDelaySeconds = max(2, (int) config('services.grok.video_poll_delay_seconds', 5));
        $this->xaiFallbackToStability = filter_var(
            config('services.grok.video_fallback_to_stability', true),
            FILTER_VALIDATE_BOOL
        );

        $this->client = new Client([
            'timeout' => max(1, (int) config('services.stability_ai.video_timeout', 300)),
            'read_timeout' => max(1, (int) config('services.stability_ai.video_read_timeout', 300)),
            'connect_timeout' => max(1, (int) config('services.stability_ai.connect_timeout', 30)),
            'verify' => false,
            'headers' => [
                'Authorization' => 'Bearer ' . $this->apiKey,
                'User-Agent' => 'KwatiAI/1.0',
            ],
        ]);

        $this->xaiClient = new Client([
            'timeout' => max(1, (int) config('services.grok.video_timeout', 900)),
            'read_timeout' => max(1, (int) config('services.grok.video_read_timeout', 900)),
            'connect_timeout' => max(1, (int) config('services.grok.video_connect_timeout', 30)),
            'verify' => config('services.grok.verify_ssl', true),
            'headers' => [
                'Authorization' => 'Bearer ' . $this->xaiApiKey,
                'User-Agent' => 'KwatiAI/1.0',
            ],
        ]);
    }

    public function generateFromPrompt(
        string $prompt,
        array $options = [],
        string|int|null $chatId = null
    ): array {
        @set_time_limit(0);

        $prompt = trim($prompt);

        if ($prompt === '') {
            throw new \InvalidArgumentException('Enter a prompt for the video.');
        }

        if (empty($this->apiKey) && empty($this->xaiApiKey)) {
            throw new \RuntimeException('Video generation API key is not configured.');
        }

        Log::info('Starting prompt-to-video generation', [
            'prompt_preview' => Str::limit($prompt, 120, ''),
            'chat_id' => $chatId,
        ]);

        $xaiException = null;

        if ($this->canUseXaiVideo()) {
            try {
                return $this->generateWithXai($prompt, $options, $chatId);
            } catch (\Throwable $e) {
                $xaiException = $e;

                Log::warning('xAI video generation failed, trying Stability AI fallback if enabled', [
                    'error' => $e->getMessage(),
                    'fallback_enabled' => $this->xaiFallbackToStability,
                    'chat_id' => $chatId,
                ]);

                if (!$this->xaiFallbackToStability) {
                    throw new \RuntimeException($e->getMessage());
                }
            }
        }

        if (empty($this->apiKey)) {
            throw new \RuntimeException(
                'Video generation failed: ' . ($xaiException?->getMessage() ?? 'Stability AI API key is not configured.')
            );
        }

        try {
            return $this->generateWithStability($prompt, $options, $chatId);
        } catch (\Throwable $e) {
            if ($xaiException instanceof \Throwable) {
                throw new \RuntimeException(
                    'Video generation failed with xAI (' . $xaiException->getMessage() . ') and Stability AI (' . $e->getMessage() . ').'
                );
            }

            throw $e;
        }
    }

    private function generateWithXai(string $prompt, array $options, string|int|null $chatId): array
    {
        $duration = $this->clampInt((int) ($options['duration'] ?? config('services.grok.video_duration', 5)), 1, 15);
        $resolution = $this->normalizeXaiResolution((string) ($options['resolution'] ?? config('services.grok.video_resolution', '480p')));

        $payload = [
            'model' => $this->xaiVideoModel,
            'prompt' => $this->appendMotionInstruction($prompt, $options['motion'] ?? null),
            'duration' => $duration,
            'resolution' => $resolution,
        ];

        $firstFrameContent = $this->getSuppliedFirstFrameContent($options);
        if ($firstFrameContent !== null) {
            $payload['image'] = [
                'url' => $this->imageContentToDataUri($firstFrameContent),
            ];
        }

        Log::info('Starting xAI video generation', [
            'model' => $this->xaiVideoModel,
            'duration' => $duration,
            'resolution' => $resolution,
            'has_first_frame' => $firstFrameContent !== null,
            'chat_id' => $chatId,
        ]);

        $endpoint = $this->xaiBaseUrl . '/videos/generations';

        try {
            $response = $this->xaiClient->post($endpoint, [
                'headers' => [
                    'Accept' => 'application/json',
                    'Authorization' => 'Bearer ' . $this->xaiApiKey,
                    'Content-Type' => 'application/json',
                ],
                'json' => $payload,
            ]);
        } catch (RequestException $e) {
            throw new \RuntimeException($this->formatProviderError($e, 'xAI video generation request failed', $endpoint));
        }

        $responsePayload = $this->decodeJsonBody((string) $response->getBody(), 'xAI video generation');
        $requestId = $this->extractXaiRequestId($responsePayload);

        if ($requestId === null) {
            throw new \RuntimeException('xAI video generation did not return a request ID.');
        }

        Log::info('xAI video generation started', [
            'request_id' => $requestId,
            'chat_id' => $chatId,
        ]);

        $resultPayload = $this->pollXaiVideoResult($requestId);
        $videoUrl = $this->extractXaiVideoUrl($resultPayload);

        if ($videoUrl === null) {
            throw new \RuntimeException('xAI video generation completed without a video URL.');
        }

        $videoContent = $this->downloadXaiVideo($videoUrl);
        $video = $this->saveVideo(
            videoContent: $videoContent,
            prompt: $prompt,
            generationId: $requestId,
            chatId: $chatId,
            endpoint: $endpoint,
            metadata: [
                'provider' => 'xai',
                'model' => $this->xaiVideoModel,
                'request_id' => $requestId,
                'source_url' => $videoUrl,
                'duration' => $resultPayload['duration'] ?? $duration,
                'resolution' => $resolution,
            ],
        );

        return [
            'success' => true,
            'type' => 'video_generation',
            'provider' => 'xai',
            'model' => $this->xaiVideoModel,
            'prompt' => $prompt,
            'generation_id' => $requestId,
            'videos' => [$video],
            'videos_count' => 1,
            'message' => 'Video generated successfully',
            'user_message' => 'Here is your generated video.',
            'timestamp' => now()->toISOString(),
            'stop_generation' => true,
        ];
    }

    private function generateWithStability(string $prompt, array $options, string|int|null $chatId): array
    {
        $frameContent = $this->resolveFirstFrameContent($prompt, $options);

        [$generationId, $videoEndpoint] = $this->startImageToVideo($frameContent, $options);
        $videoContent = $this->pollVideoResult($generationId, $videoEndpoint);
        $video = $this->saveVideo($videoContent, $prompt, $generationId, $chatId, $videoEndpoint);

        return [
            'success' => true,
            'type' => 'video_generation',
            'provider' => 'stability_ai',
            'model' => 'stable-video',
            'prompt' => $prompt,
            'generation_id' => $generationId,
            'videos' => [$video],
            'videos_count' => 1,
            'message' => 'Video generated successfully',
            'user_message' => 'Here is your generated video.',
            'timestamp' => now()->toISOString(),
            'stop_generation' => true,
        ];
    }

    private function startImageToVideo(string $imageContent, array $options): array
    {
        $multipart = [
            [
                'name' => 'image',
                'contents' => $imageContent,
                'filename' => 'first-frame.png',
                'headers' => ['Content-Type' => 'image/png'],
            ],
            [
                'name' => 'cfg_scale',
                'contents' => (string) $this->clampFloat((float) ($options['cfg_scale'] ?? 1.8), 0.0, 10.0),
            ],
            [
                'name' => 'motion_bucket_id',
                'contents' => (string) $this->clampInt((int) ($options['motion_bucket_id'] ?? 127), 1, 255),
            ],
        ];

        if (isset($options['seed'])) {
            $multipart[] = [
                'name' => 'seed',
                'contents' => (string) $this->clampInt((int) $options['seed'], 0, 4294967294),
            ];
        }

        $lastException = null;
        foreach ($this->videoEndpoints() as $endpoint) {
            try {
                $response = $this->client->post($endpoint, [
                    'headers' => [
                        'Accept' => 'application/json',
                        'Authorization' => 'Bearer ' . $this->apiKey,
                    ],
                    'multipart' => $multipart,
                ]);
            } catch (ClientException $e) {
                $lastException = $e;

                if (($e->getResponse()?->getStatusCode() ?? null) === 404) {
                    Log::warning('Stability AI video endpoint returned 404, trying fallback if available', [
                        'endpoint' => $endpoint,
                    ]);

                    continue;
                }

                throw new \RuntimeException($this->formatProviderError($e, 'Video generation request failed', $endpoint));
            }

            $payload = json_decode((string) $response->getBody(), true);
            $generationId = $payload['id'] ?? $payload['generation_id'] ?? null;

            if (!is_string($generationId) || $generationId === '') {
                throw new \RuntimeException('Video generation did not return a generation ID.');
            }

            Log::info('Stability AI video generation started', [
                'endpoint' => $endpoint,
                'generation_id' => $generationId,
            ]);

            return [$generationId, $endpoint];
        }

        if ($lastException instanceof ClientException) {
            throw new \RuntimeException($this->formatProviderError(
                $lastException,
                'Video generation request failed. Stability returned 404 for the configured video endpoint and fallback. Check STABILITY_AI_VIDEO_ENDPOINT or whether this API key has image-to-video access',
                $this->endpoint
            ));
        }

        throw new \RuntimeException('Video generation request failed before it could be submitted.');
    }

    private function resolveFirstFrameContent(string $prompt, array $options): string
    {
        if (isset($options['first_frame_content']) && is_string($options['first_frame_content']) && $options['first_frame_content'] !== '') {
            Log::info('Using supplied first frame for video generation', [
                'source' => $options['first_frame_source'] ?? null,
            ]);

            return $options['first_frame_content'];
        }

        $frameResult = $this->imageService->generateImage(
            prompt: $prompt,
            model: 'stable-image-core',
            n: 1,
            options: [
                'force_model' => 'stable-image-core',
                'aspect_ratio' => '16:9',
                'output_format' => 'png',
            ],
        );

        $firstFrame = $frameResult['images'][0]['b64_json'] ?? null;
        if (!is_string($firstFrame) || $firstFrame === '') {
            throw new \RuntimeException('Could not create the first frame for the video.');
        }

        $frameContent = base64_decode($firstFrame, true);
        if ($frameContent === false) {
            throw new \RuntimeException('Could not decode the first frame for the video.');
        }

        return $frameContent;
    }

    private function pollVideoResult(string $generationId, string $endpoint): string
    {
        $resultUrl = $endpoint . '/result/' . urlencode($generationId);

        for ($attempt = 1; $attempt <= $this->pollAttempts; $attempt++) {
            try {
                $response = $this->client->get($resultUrl, [
                    'headers' => [
                        'Accept' => 'video/mp4',
                        'Authorization' => 'Bearer ' . $this->apiKey,
                    ],
                    'http_errors' => false,
                ]);
            } catch (RequestException $e) {
                throw new \RuntimeException($this->formatProviderError($e, 'Video result request failed'));
            }

            $status = $response->getStatusCode();
            if ($status === 202) {
                sleep($this->pollDelaySeconds);
                continue;
            }

            if ($status !== 200) {
                $body = trim((string) $response->getBody());
                throw new \RuntimeException("Video generation failed with status {$status}" . ($body !== '' ? ": {$body}" : '.'));
            }

            $content = $this->extractVideoContent(
                (string) $response->getBody(),
                $response->getHeaderLine('Content-Type')
            );
            if ($content === '') {
                throw new \RuntimeException('Video generation returned an empty file.');
            }

            return $content;
        }

        throw new \RuntimeException('Video generation is still processing. Please try again in a moment.');
    }

    private function saveVideo(
        string $videoContent,
        string $prompt,
        string $generationId,
        string|int|null $chatId,
        string $endpoint,
        array $metadata = []
    ): array
    {
        $directory = 'user-content/generated-videos/' . date('Y/m/d');
        $filename = 'video-' . Str::uuid() . '.mp4';
        $path = $directory . '/' . $filename;
        $disk = Storage::disk('public');
        $watermark = $this->applyKwatiVideoWatermark($videoContent);
        $videoContent = $watermark['content'];

        $disk->put($path, $videoContent);

        $size = $disk->size($path);
        $url = $disk->url($path);
        $publicPath = parse_url($url, PHP_URL_PATH) ?: $url;

        return [
            'filename' => $filename,
            'path' => $path,
            'url' => $publicPath,
            'mime_type' => 'video/mp4',
            'size' => $size,
            'prompt' => $prompt,
            'generation_id' => $generationId,
            'metadata' => [
                'provider' => $metadata['provider'] ?? 'stability_ai',
                'model' => $metadata['model'] ?? 'stable-video',
                'chat_id' => $chatId,
                'endpoint' => $endpoint,
                'generated_at' => now()->toISOString(),
                'watermark' => $watermark['metadata'],
            ] + $metadata,
        ];
    }

    private function applyKwatiVideoWatermark(string $videoContent): array
    {
        if (!filter_var(config('services.video_watermark.enabled', true), FILTER_VALIDATE_BOOL)) {
            return [
                'content' => $videoContent,
                'metadata' => [
                    'applied' => false,
                    'reason' => 'disabled',
                ],
            ];
        }

        $logoPath = public_path(trim((string) config('services.video_watermark.logo_path', 'logo.png'), '/\\'));
        if (!is_file($logoPath)) {
            return $this->handleVideoWatermarkUnavailable($videoContent, 'Kwati video watermark logo was not found.');
        }

        $ffmpeg = $this->resolveFfmpegBinary();
        if ($ffmpeg === null) {
            return $this->handleVideoWatermarkUnavailable(
                $videoContent,
                'FFmpeg is required to watermark generated videos. Install FFmpeg or set VIDEO_FFMPEG_BINARY to ffmpeg.exe.'
            );
        }

        $inputPath = tempnam(sys_get_temp_dir(), 'kwati-video-in-');
        $outputBase = tempnam(sys_get_temp_dir(), 'kwati-video-out-');

        if ($inputPath === false || $outputBase === false) {
            return $this->handleVideoWatermarkUnavailable($videoContent, 'Could not create temporary video files for watermarking.');
        }

        $outputPath = $outputBase . '.mp4';
        @unlink($outputBase);

        try {
            if (file_put_contents($inputPath, $videoContent) === false) {
                return $this->handleVideoWatermarkUnavailable($videoContent, 'Could not write temporary source video for watermarking.');
            }

            $watermarkedContent = $this->runFfmpegWatermark($ffmpeg, $inputPath, $logoPath, $outputPath);

            return [
                'content' => $watermarkedContent,
                'metadata' => [
                    'applied' => true,
                    'logo' => basename($logoPath),
                    'position' => (string) config('services.video_watermark.position', 'bottom-right'),
                    'width' => max(24, (int) config('services.video_watermark.width', 140)),
                    'opacity' => $this->clampFloat((float) config('services.video_watermark.opacity', 0.9), 0.05, 1.0),
                ],
            ];
        } finally {
            @unlink($inputPath);
            @unlink($outputPath);
        }
    }

    private function runFfmpegWatermark(string $ffmpeg, string $inputPath, string $logoPath, string $outputPath): string
    {
        $width = max(24, (int) config('services.video_watermark.width', 140));
        $margin = max(0, (int) config('services.video_watermark.margin', 24));
        $opacity = $this->clampFloat((float) config('services.video_watermark.opacity', 0.9), 0.05, 1.0);
        [$overlayX, $overlayY] = $this->resolveWatermarkOverlay((string) config('services.video_watermark.position', 'bottom-right'), $margin);

        $filter = sprintf(
            '[1:v]scale=%d:-1,format=rgba,colorchannelmixer=aa=%s[wm];[0:v][wm]overlay=%s:%s:format=auto[v]',
            $width,
            rtrim(rtrim(sprintf('%.3F', $opacity), '0'), '.'),
            $overlayX,
            $overlayY
        );

        $command = [
            $ffmpeg,
            '-y',
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            $inputPath,
            '-i',
            $logoPath,
            '-filter_complex',
            $filter,
            '-map',
            '[v]',
            '-map',
            '0:a?',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-preset',
            'veryfast',
            '-crf',
            '20',
            '-c:a',
            'copy',
            '-movflags',
            '+faststart',
            $outputPath,
        ];

        $stdoutPath = tempnam(sys_get_temp_dir(), 'kwati-ffmpeg-out-');
        $stderrPath = tempnam(sys_get_temp_dir(), 'kwati-ffmpeg-err-');
        if ($stdoutPath === false || $stderrPath === false) {
            throw new \RuntimeException('Could not create temporary FFmpeg log files.');
        }

        $descriptorSpec = [
            0 => ['pipe', 'r'],
            1 => ['file', $stdoutPath, 'w'],
            2 => ['file', $stderrPath, 'w'],
        ];

        try {
            $process = @proc_open($command, $descriptorSpec, $pipes, base_path(), null, ['bypass_shell' => true]);
            if (!is_resource($process)) {
                throw new \RuntimeException('Could not start FFmpeg for video watermarking.');
            }

            fclose($pipes[0]);

            $exitCode = proc_close($process);
            $stdout = is_file($stdoutPath) ? (file_get_contents($stdoutPath) ?: '') : '';
            $stderr = is_file($stderrPath) ? (file_get_contents($stderrPath) ?: '') : '';

            if ($exitCode !== 0 || !is_file($outputPath) || filesize($outputPath) === 0) {
                Log::error('FFmpeg video watermark failed', [
                    'exit_code' => $exitCode,
                    'stdout' => Str::limit($stdout, 1000),
                    'stderr' => Str::limit($stderr, 2000),
                ]);

                throw new \RuntimeException('Failed to apply Kwati AI watermark to generated video.');
            }

            $content = file_get_contents($outputPath);
            if ($content === false || $content === '') {
                throw new \RuntimeException('Watermarked video output was empty.');
            }

            return $content;
        } finally {
            @unlink($stdoutPath);
            @unlink($stderrPath);
        }
    }

    private function handleVideoWatermarkUnavailable(string $videoContent, string $reason): array
    {
        if (filter_var(config('services.video_watermark.required', true), FILTER_VALIDATE_BOOL)) {
            throw new \RuntimeException($reason);
        }

        Log::warning('Saving generated video without Kwati watermark', [
            'reason' => $reason,
        ]);

        return [
            'content' => $videoContent,
            'metadata' => [
                'applied' => false,
                'reason' => $reason,
            ],
        ];
    }

    private function resolveFfmpegBinary(): ?string
    {
        $binary = trim((string) config('services.video_watermark.ffmpeg_binary', 'ffmpeg'));
        if ($binary === '') {
            return null;
        }

        if ($this->pathLooksQualified($binary)) {
            return is_file($binary) ? $binary : null;
        }

        return $this->findExecutableOnPath($binary);
    }

    private function pathLooksQualified(string $path): bool
    {
        return str_contains($path, DIRECTORY_SEPARATOR)
            || str_contains($path, '/')
            || (bool) preg_match('/^[A-Za-z]:[\\\\\\/]/', $path);
    }

    private function findExecutableOnPath(string $binary): ?string
    {
        $paths = explode(PATH_SEPARATOR, getenv('PATH') ?: '');
        $extensions = [''];

        if (PHP_OS_FAMILY === 'Windows') {
            $pathext = getenv('PATHEXT') ?: '.EXE;.BAT;.CMD';
            $extensions = array_unique(array_merge([''], array_map('strtolower', explode(';', $pathext))));
        }

        foreach ($paths as $path) {
            if ($path === '') {
                continue;
            }

            foreach ($extensions as $extension) {
                $candidate = rtrim($path, DIRECTORY_SEPARATOR . '/') . DIRECTORY_SEPARATOR . $binary;
                if ($extension !== '' && !str_ends_with(strtolower($candidate), $extension)) {
                    $candidate .= $extension;
                }

                if (is_file($candidate)) {
                    return $candidate;
                }
            }
        }

        return null;
    }

    private function resolveWatermarkOverlay(string $position, int $margin): array
    {
        return match ($position) {
            'top-left' => [(string) $margin, (string) $margin],
            'top-right' => ["main_w-overlay_w-{$margin}", (string) $margin],
            'bottom-left' => [(string) $margin, "main_h-overlay_h-{$margin}"],
            default => ["main_w-overlay_w-{$margin}", "main_h-overlay_h-{$margin}"],
        };
    }

    private function canUseXaiVideo(): bool
    {
        return !empty($this->xaiApiKey) && $this->xaiVideoModel !== '';
    }

    private function getSuppliedFirstFrameContent(array $options): ?string
    {
        if (isset($options['first_frame_content']) && is_string($options['first_frame_content']) && $options['first_frame_content'] !== '') {
            Log::info('Using supplied first frame for xAI video generation', [
                'source' => $options['first_frame_source'] ?? null,
            ]);

            return $options['first_frame_content'];
        }

        return null;
    }

    private function appendMotionInstruction(string $prompt, mixed $motion): string
    {
        if (!is_string($motion) || !in_array($motion, ['low', 'medium', 'high'], true)) {
            return $prompt;
        }

        return trim($prompt) . "\n\nMotion intensity: {$motion}.";
    }

    private function pollXaiVideoResult(string $requestId): array
    {
        $resultUrl = $this->xaiBaseUrl . '/videos/' . urlencode($requestId);

        for ($attempt = 1; $attempt <= $this->xaiPollAttempts; $attempt++) {
            try {
                $response = $this->xaiClient->get($resultUrl, [
                    'headers' => [
                        'Accept' => 'application/json',
                        'Authorization' => 'Bearer ' . $this->xaiApiKey,
                    ],
                ]);
            } catch (RequestException $e) {
                throw new \RuntimeException($this->formatProviderError($e, 'xAI video status request failed', $resultUrl));
            }

            $payload = $this->decodeJsonBody((string) $response->getBody(), 'xAI video status');
            $status = strtolower((string) ($payload['status'] ?? ''));

            if ($this->extractXaiVideoUrl($payload) !== null) {
                return $payload;
            }

            if (in_array($status, ['failed', 'error', 'cancelled', 'canceled', 'expired'], true)) {
                throw new \RuntimeException('xAI video generation failed: ' . $this->extractProviderErrorMessage($payload));
            }

            if (!in_array($status, ['queued', 'pending', 'running', 'processing', 'in_progress', ''], true)) {
                Log::debug('Waiting on xAI video generation with unrecognized status', [
                    'request_id' => $requestId,
                    'status' => $status,
                    'attempt' => $attempt,
                ]);
            }

            sleep($this->xaiPollDelaySeconds);
        }

        throw new \RuntimeException('xAI video generation is still processing. Please try again in a moment.');
    }

    private function downloadXaiVideo(string $videoUrl): string
    {
        try {
            $response = $this->xaiClient->get($videoUrl, [
                'headers' => [
                    'Accept' => 'video/mp4',
                ],
            ]);
        } catch (RequestException $e) {
            $status = $e->getResponse()?->getStatusCode();

            if (!in_array($status, [401, 403], true)) {
                throw new \RuntimeException($this->formatProviderError($e, 'xAI video download failed', $videoUrl));
            }

            try {
                $response = $this->xaiClient->get($videoUrl, [
                    'headers' => [
                        'Accept' => 'video/mp4',
                        'Authorization' => 'Bearer ' . $this->xaiApiKey,
                    ],
                ]);
            } catch (RequestException $retryException) {
                throw new \RuntimeException($this->formatProviderError($retryException, 'xAI video download failed', $videoUrl));
            }
        }

        $content = (string) $response->getBody();
        if ($content === '') {
            throw new \RuntimeException('xAI video download returned an empty file.');
        }

        return $content;
    }

    private function decodeJsonBody(string $body, string $context): array
    {
        $payload = json_decode($body, true);

        if (!is_array($payload)) {
            throw new \RuntimeException("Invalid {$context} response.");
        }

        return $payload;
    }

    private function extractXaiRequestId(array $payload): ?string
    {
        foreach (['request_id', 'id', 'generation_id'] as $key) {
            if (isset($payload[$key]) && is_string($payload[$key]) && $payload[$key] !== '') {
                return $payload[$key];
            }
        }

        return null;
    }

    private function extractXaiVideoUrl(array $payload): ?string
    {
        $candidates = [
            $payload['url'] ?? null,
            $payload['video_url'] ?? null,
            $payload['video']['url'] ?? null,
            $payload['data']['url'] ?? null,
            $payload['data']['video_url'] ?? null,
            $payload['data']['video']['url'] ?? null,
        ];

        foreach ($candidates as $candidate) {
            if (is_string($candidate) && $candidate !== '') {
                return $candidate;
            }
        }

        return null;
    }

    private function extractProviderErrorMessage(array $payload): string
    {
        $error = $payload['error'] ?? $payload['message'] ?? 'Unknown provider error.';

        if (is_array($error)) {
            $error = $error['message'] ?? json_encode($error);
        }

        return is_string($error) && $error !== '' ? $error : 'Unknown provider error.';
    }

    private function imageContentToDataUri(string $imageContent): string
    {
        return 'data:' . $this->detectImageMimeType($imageContent) . ';base64,' . base64_encode($imageContent);
    }

    private function normalizeXaiResolution(string $resolution): string
    {
        return in_array($resolution, ['480p', '720p'], true) ? $resolution : '480p';
    }

    private function detectImageMimeType(string $content): string
    {
        if (str_starts_with($content, "\x89PNG\r\n\x1a\n")) {
            return 'image/png';
        }

        if (str_starts_with($content, "\xff\xd8\xff")) {
            return 'image/jpeg';
        }

        if (str_starts_with($content, 'RIFF') && substr($content, 8, 4) === 'WEBP') {
            return 'image/webp';
        }

        return 'image/png';
    }

    private function extractVideoContent(string $body, string $contentType): string
    {
        if (str_contains($contentType, 'application/json')) {
            $payload = json_decode($body, true);
            $base64Video = is_array($payload) ? ($payload['video'] ?? null) : null;

            if (is_string($base64Video) && $base64Video !== '') {
                $decoded = base64_decode($base64Video, true);
                return $decoded === false ? '' : $decoded;
            }
        }

        return $body;
    }

    private function videoEndpoints(): array
    {
        return array_values(array_unique(array_filter([
            $this->endpoint,
            $this->fallbackEndpoint,
        ])));
    }

    private function formatProviderError(RequestException $e, string $fallback, ?string $endpoint = null): string
    {
        $response = $e->getResponse();
        $body = $response ? trim((string) $response->getBody()) : '';
        $status = $response ? $response->getStatusCode() : null;
        $endpointContext = $endpoint ? " Endpoint: {$endpoint}." : '';

        if ($body !== '') {
            return $fallback . ($status ? " HTTP {$status}." : '') . $endpointContext . ' ' . Str::limit($body, 500);
        }

        return $fallback . ($status ? " HTTP {$status}." : '') . $endpointContext . ' ' . $e->getMessage();
    }

    private function clampInt(int $value, int $min, int $max): int
    {
        return max($min, min($max, $value));
    }

    private function clampFloat(float $value, float $min, float $max): float
    {
        return max($min, min($max, $value));
    }
}
