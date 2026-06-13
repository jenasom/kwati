<?php

namespace App\Http\Controllers\Api\Chat;

use App\Http\Controllers\Controller;
use App\Models\Conversation;
use App\Services\PythonDocumentGenerationService;
use App\Services\Chat\ChatConversationService;
use App\Services\Chat\ChatMessageService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

class AnalyticsController extends Controller
{
    public function __construct(
        private readonly ChatMessageService $messages,
        private readonly ChatConversationService $conversations,
        private readonly PythonDocumentGenerationService $documentGeneration,
    ) {
    }

    public function analyze(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'message' => ['required', 'string'],
            'model' => ['nullable', 'string'],
            'files' => ['required', 'array', 'min:1'],
            'files.*.name' => ['required', 'string'],
            'files.*.type' => ['nullable', 'string'],
            'files.*.data' => ['required', 'string'],
        ]);

        if (empty($validated['files'])) {
            throw ValidationException::withMessages([
                'files' => 'Attach at least one file for analysis.',
            ]);
        }

        $prepared = $this->messages->analyzeSync($request->user(), [
            'message' => $validated['message'],
            'model' => $validated['model'] ?? 'grok-4',
            'type' => 'text',
            'files' => $validated['files'],
        ]);

        return response()->json([
            'success' => true,
            'conversation_id' => $prepared['conversation']->id,
            'assistant_message_id' => $prepared['assistant_message']->id,
            'assistant_message' => $this->conversations->serializeMessage($prepared['assistant_message']),
        ]);
    }

    public function export(Request $request, Conversation $conversation): BinaryFileResponse
    {
        $payload = $this->conversations->show($request->user(), $conversation);
        $messages = collect($payload['messages'] ?? []);

        $assistantMessage = $messages
            ->reverse()
            ->first(fn (array $message) => ($message['role'] ?? null) === 'assistant'
                && trim((string) (($message['content_markdown'] ?? '') ?: ($message['content_text'] ?? ''))) !== '');

        abort_unless(is_array($assistantMessage), 422, 'Analytics report is not ready yet.');

        $rawMarkdown = (string) (($assistantMessage['content_markdown'] ?? '') ?: ($assistantMessage['content_text'] ?? ''));
        $presentationMarkdown = $this->buildPresentationMarkdown($rawMarkdown);
        $title = (string) ($payload['title'] ?? 'Analysis report');

        $artifact = $this->documentGeneration->generateDocument(
            title: $title,
            contentMarkdown: $presentationMarkdown,
            format: 'pptx',
            documentType: 'analytics_report',
            options: [
                'design_style' => 'boardroom',
                'design_description' => 'Modern professional executive analytics deck with premium boardroom styling, clean data storytelling, confident layouts, and polished business typography.',
            ],
        );

        return response()->download(
            Storage::disk('public')->path($artifact['path']),
            $artifact['filename'],
            ['Content-Type' => $artifact['mime_type']]
        );
    }

    private function buildPresentationMarkdown(string $markdown): string
    {
        $chartSlides = [];
        $chartSummaries = [];

        $cleaned = preg_replace_callback('/```kwati-chart\s*([\s\S]*?)```/i', function (array $matches) use (&$chartSlides): string {
            $parsed = json_decode(trim($matches[1]), true);

            if (!is_array($parsed) || !isset($parsed['type'], $parsed['title'], $parsed['labels'], $parsed['series'])) {
                return '';
            }

            $type = (string) $parsed['type'];
            $title = (string) $parsed['title'];
            $description = trim((string) ($parsed['description'] ?? ''));
            $labels = is_array($parsed['labels']) ? array_values($parsed['labels']) : [];
            $seriesList = is_array($parsed['series']) ? array_values($parsed['series']) : [];

            foreach ($seriesList as $seriesIndex => $series) {
                if (!is_array($series) || !isset($series['data']) || !is_array($series['data'])) {
                    continue;
                }

                $seriesName = trim((string) ($series['name'] ?? 'Series ' . ($seriesIndex + 1)));
                $headingPrefix = match ($type) {
                    'pie' => 'Pie Chart',
                    'line' => 'Line Chart',
                    'area' => 'Area Chart',
                    'histogram' => 'Histogram',
                    default => 'Bar Chart',
                };

                $includeSeriesNameInTitle = count($seriesList) > 1 && $type !== 'pie';
                $slideLines = ['## ' . trim($headingPrefix . ' ' . $title . ($includeSeriesNameInTitle && $seriesName !== '' ? ' - ' . $seriesName : ''))];

                if ($description !== '') {
                    $slideLines[] = $description;
                }

                if ($seriesName !== '' && !$includeSeriesNameInTitle && count($seriesList) > 1) {
                    $slideLines[] = 'Series: ' . $seriesName;
                }

                if ($type !== 'pie') {
                    $slideLines[] = 'XAxis: ' . ($this->labelsLookTemporal($labels) ? 'Period' : 'Category');
                    $slideLines[] = 'YAxis: ' . $this->inferYAxisLabel($title, $description);
                }

                foreach (array_values($series['data']) as $index => $value) {
                    $label = trim((string) ($labels[$index] ?? 'Item ' . ($index + 1)));
                    if ($label === '' || !is_numeric($value)) {
                        continue;
                    }

                    $slideLines[] = '- ' . $label . ': ' . $value;
                }

                if (count($slideLines) > 2 || ($description === '' && count($slideLines) > 1)) {
                    $chartSlides[] = implode("\n", $slideLines);
                }
            }

            return '';
        }, $markdown) ?? $markdown;

        $normalized = preg_replace('/^\s*\d+\.\s+(.+)$/m', '## $1', $cleaned) ?? $cleaned;
        $normalized = preg_replace('/\n{3,}/', "\n\n", trim($normalized)) ?? trim($normalized);

        $sections = $this->presentationSectionsFromMarkdown($normalized);
        $agenda = [
            'Introduction',
            'Key Insights',
            'Data Analysis',
            'Charts & Statistics',
            'Recommendations',
            'Conclusion',
        ];

        $introduction = $this->sectionBullets(
            $this->pickSectionText($sections, ['introduction', 'overview', 'executive summary', 'summary'], 0),
            3
        );

        $keyInsights = $this->metricFirstBullets(
            $this->pickSectionText($sections, ['key insights', 'insights', 'highlights', 'findings', 'performance summary'], 0),
            4
        );

        $dataAnalysis = $this->sectionBullets(
            $this->pickSectionText($sections, ['data analysis', 'analysis', 'breakdown', 'details', 'drivers', 'trends'], 1),
            4
        );

        $recommendations = $this->sectionBullets(
            $this->pickSectionText($sections, ['recommendations', 'actions', 'next steps', 'opportunities'], count($sections) - 2),
            4
        );

        $conclusion = $this->sectionBullets(
            $this->pickSectionText($sections, ['conclusion', 'summary', 'final takeaway'], count($sections) - 1),
            3
        );

        if ($introduction === []) {
            $introduction = $this->sectionBullets($normalized, 3);
        }

        if ($keyInsights === []) {
            $keyInsights = $this->metricFirstBullets($normalized, 4);
        }

        if ($dataAnalysis === []) {
            $dataAnalysis = $this->sectionBullets($normalized, 4);
        }

        if ($recommendations === []) {
            $recommendations = $this->fallbackRecommendations($normalized);
        }

        if ($conclusion === []) {
            $conclusion = array_slice(array_values(array_unique(array_merge($keyInsights, $recommendations))), 0, 3);
        }

        $chartSummaries = $this->chartSummaryBullets($chartSlides);

        $slides = [
            '## Agenda' . "\n" . $this->markdownBullets($agenda),
            '## Introduction' . "\n" . $this->markdownBullets($introduction),
            '## Key Insights' . "\n" . $this->markdownBullets($keyInsights),
            '## Data Analysis' . "\n" . $this->markdownBullets($dataAnalysis),
            '## Charts & Statistics' . "\n" . $this->markdownBullets($chartSummaries),
            implode("\n\n", $chartSlides),
            '## Recommendations' . "\n" . $this->markdownBullets($recommendations),
            '## Conclusion' . "\n" . $this->markdownBullets($conclusion),
            "## Thank You\n- Questions and discussion\n- Detailed appendix available on request",
        ];

        return trim(implode("\n\n", array_filter($slides, fn (string $slide): bool => trim($slide) !== '')));
    }

    private function presentationSectionsFromMarkdown(string $markdown): array
    {
        $chunks = preg_split('/(?=^##\s+)/m', $markdown) ?: [];
        $sections = [];

        foreach ($chunks as $chunk) {
            $chunk = trim($chunk);

            if ($chunk === '') {
                continue;
            }

            if (preg_match('/^##\s+(.+?)\n([\s\S]*)$/', $chunk, $matches)) {
                $sections[] = [
                    'title' => trim($matches[1]),
                    'content' => trim($matches[2]),
                ];
                continue;
            }

            $sections[] = [
                'title' => 'Overview',
                'content' => $chunk,
            ];
        }

        return $sections;
    }

    private function pickSectionText(array $sections, array $keywords, int $fallbackIndex = 0): string
    {
        foreach ($sections as $section) {
            $title = Str::lower((string) ($section['title'] ?? ''));

            foreach ($keywords as $keyword) {
                if (str_contains($title, Str::lower($keyword))) {
                    return (string) ($section['content'] ?? '');
                }
            }
        }

        return (string) ($sections[$fallbackIndex]['content'] ?? '');
    }

    private function sectionBullets(string $text, int $limit = 4): array
    {
        $text = trim($text);

        if ($text === '') {
            return [];
        }

        $lines = preg_split('/\R+/', $text) ?: [];
        $bullets = [];

        foreach ($lines as $line) {
            $line = trim(preg_replace('/^[-*]\s+/', '', $line) ?? $line);
            $line = trim(preg_replace('/^\d+\.\s+/', '', $line) ?? $line);

            if ($line === '' || str_starts_with($line, 'Series:') || str_starts_with($line, 'XAxis:') || str_starts_with($line, 'YAxis:')) {
                continue;
            }

            foreach (preg_split('/(?<=[\.\!\?])\s+/', $line) ?: [] as $sentence) {
                $sentence = $this->presentationSentence($sentence);

                if ($sentence === '') {
                    continue;
                }

                $bullets[] = $sentence;

                if (count($bullets) >= $limit) {
                    return array_values(array_unique($bullets));
                }
            }
        }

        return array_values(array_unique(array_slice($bullets, 0, $limit)));
    }

    private function metricFirstBullets(string $text, int $limit = 4): array
    {
        $bullets = $this->sectionBullets($text, max($limit * 2, 6));
        $withMetrics = array_values(array_filter($bullets, fn (string $bullet): bool => preg_match('/\d|%|\$|£|€|kpi|growth|decline|increase|decrease/i', $bullet) === 1));
        $withoutMetrics = array_values(array_filter($bullets, fn (string $bullet): bool => !in_array($bullet, $withMetrics, true)));

        return array_slice(array_values(array_unique(array_merge($withMetrics, $withoutMetrics))), 0, $limit);
    }

    private function fallbackRecommendations(string $text): array
    {
        $bullets = $this->sectionBullets($text, 6);

        $actionable = array_values(array_filter($bullets, fn (string $bullet): bool => preg_match('/prioriti|focus|improv|reduce|increase|expand|optimi|invest|align|monitor/i', $bullet) === 1));

        if ($actionable !== []) {
            return array_slice($actionable, 0, 4);
        }

        return array_slice(array_map(
            fn (string $bullet): string => Str::finish(Str::limit($bullet, 110, ''), '.'),
            $bullets
        ), 0, 4);
    }

    private function chartSummaryBullets(array $chartSlides): array
    {
        $bullets = [];

        foreach ($chartSlides as $slide) {
            if (!preg_match('/^##\s+(.+)$/m', $slide, $matches)) {
                continue;
            }

            $headline = trim($matches[1]);
            $headline = preg_replace('/^(Pie|Bar|Line|Area|Histogram)\s+Chart\s+/i', '', $headline) ?? $headline;
            $headline = preg_replace('/\s+-\s+[^-]+$/', '', $headline) ?? $headline;
            $headline = $this->presentationSentence($headline);

            if ($headline !== '') {
                $bullets[] = $headline;
            }
        }

        if ($bullets === []) {
            return [
                'Editable charts highlight the most important metrics and category comparisons.',
                'Visual summaries keep the analysis presentation-friendly for leadership review.',
            ];
        }

        return array_slice(array_values(array_unique(array_map(
            fn (string $bullet): string => Str::finish($bullet, '.'),
            $bullets
        ))), 0, 4);
    }

    private function markdownBullets(array $items): string
    {
        $items = array_values(array_filter(array_map(fn (mixed $item): string => trim((string) $item), $items)));

        if ($items === []) {
            return '- Insight summary will appear here';
        }

        return implode("\n", array_map(fn (string $item): string => '- ' . Str::finish($item, '.'), $items));
    }

    private function presentationSentence(string $text): string
    {
        $text = trim(strip_tags($text));
        $text = preg_replace('/\s+/', ' ', $text) ?? $text;
        $text = trim($text, " \t\n\r\0\x0B-:;");

        if ($text === '') {
            return '';
        }

        $text = Str::limit($text, 110, '...');

        return Str::ucfirst($text);
    }

    private function labelsLookTemporal(array $labels): bool
    {
        if ($labels === []) {
            return false;
        }

        $temporalMatches = 0;

        foreach ($labels as $label) {
            $label = Str::lower((string) $label);

            if (preg_match('/\b(q[1-4]|fy\d{2,4}|20\d{2}|19\d{2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|week|month|quarter|year)\b/', $label) === 1) {
                $temporalMatches++;
            }
        }

        return $temporalMatches >= max(2, (int) ceil(count($labels) / 2));
    }

    private function inferYAxisLabel(string $title, string $description): string
    {
        $context = Str::lower($title . ' ' . $description);

        return match (true) {
            str_contains($context, 'share') || str_contains($context, 'rate') || str_contains($context, 'percent') || str_contains($context, 'percentage') => 'Percentage',
            str_contains($context, 'revenue') || str_contains($context, 'sales') => 'Revenue',
            str_contains($context, 'cost') || str_contains($context, 'expense') => 'Cost',
            str_contains($context, 'profit') || str_contains($context, 'margin') => 'Profitability',
            str_contains($context, 'customer') || str_contains($context, 'user') => 'Count',
            default => 'Value',
        };
    }
}
