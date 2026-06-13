import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Bot, CheckCircle2, Download, FileJson, FileText, LoaderCircle, MessagesSquare, Presentation, Sparkles } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
    Bar,
    BarChart,
    CartesianGrid,
    Cell,
    Legend,
    Line,
    LineChart,
    Pie,
    PieChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import AppearanceToggleDropdown from '@/components/appearance-dropdown';
import MarkdownRenderer from '@/spa/components/MarkdownRenderer';
import { apiRequest } from '@/spa/lib/api';
import { authHeaders } from '@/spa/lib/auth-token';
import type { Message } from '@/types/chat';
import { toast } from 'sonner';

type ConversationResponse = {
    conversation: {
        id: string;
        title: string;
        messages: Array<{
            id: string;
            role: string;
            status?: string;
            provider?: string | null;
            model?: string | null;
            content_markdown: string;
            content_text: string;
            attachments?: Array<{
                id: string;
                kind: string;
                name: string;
                mime_type?: string | null;
                size?: number | null;
                url?: string | null;
            }>;
            type?: string;
            created_at?: string;
        }>;
    };
};

type ChartBlock = {
    type: 'bar' | 'line' | 'pie';
    title: string;
    description?: string;
    labels: string[];
    series: Array<{
        name: string;
        data: number[];
    }>;
};

const CHART_COLORS = [
    '#2952CC',
    '#0F766E',
    '#7C3AED',
    '#EA580C',
    '#0891B2',
    '#BE123C',
    '#4F46E5',
    '#15803D',
    '#C2410C',
    '#0E7490',
    '#9333EA',
    '#1D4ED8',
];

function chartColorAt(index: number) {
    if (index < CHART_COLORS.length) {
        return CHART_COLORS[index];
    }

    const hue = (index * 137.508) % 360;
    return `hsl(${hue.toFixed(0)} 62% 48%)`;
}

export function Component() {
    const { conversationId = '' } = useParams();
    const { resolvedTheme } = useTheme();
    const [isExportingPresentation, setIsExportingPresentation] = useState(false);
    const [isExportingAnalytics, setIsExportingAnalytics] = useState(false);
    const conversation = useQuery({
        queryKey: ['spa', 'analytics-result', conversationId],
        queryFn: () => apiRequest<ConversationResponse>(`/api/chat/conversations/${conversationId}`),
        refetchInterval: (query) => {
            const data = query.state.data as ConversationResponse | undefined;
            const hasCompletedAssistant = data?.conversation.messages?.some(
                (message) => message.role === 'assistant' && (message.content_markdown?.trim() || message.content_text?.trim())
            );

            return hasCompletedAssistant ? false : 3000;
        },
    });

    const messages: Message[] =
        conversation.data?.conversation.messages.map((item) => ({
            id: item.id,
            role: item.role as Message['role'],
            status: item.status as Message['status'],
            provider: item.provider,
            model: item.model,
            content: item.content_markdown,
            content_markdown: item.content_markdown,
            content_text: item.content_text,
            attachments: item.attachments ?? [],
            type: (item.type as Message['type']) ?? 'text',
            created_at: item.created_at,
        })) ?? [];

    const assistantMessage = [...messages].reverse().find((message) => message.role === 'assistant' && (message.content_markdown?.trim() || message.content_text?.trim()));
    const uploadedFiles = messages.find((message) => message.role === 'user')?.attachments ?? [];
    const reportTitle = conversation.data?.conversation.title || 'Analysis report';
    const parsedReport = parseAnalyticsReport(assistantMessage?.content_markdown || assistantMessage?.content || '');
    const isDark = resolvedTheme === 'dark';
    const canExport = Boolean(assistantMessage);

    const handleDownloadAnalyticsFile = async () => {
        if (!assistantMessage) {
            return;
        }

        setIsExportingAnalytics(true);

        try {
            const payload = {
                format: 'kwati-analytics',
                version: 1,
                exported_at: new Date().toISOString(),
                conversation: {
                    id: conversationId,
                    title: reportTitle,
                },
                source_files: uploadedFiles.map((file) => ({
                    id: file.id,
                    name: file.name,
                    kind: file.kind,
                    mime_type: file.mime_type ?? null,
                    size: file.size ?? null,
                    url: file.url ?? null,
                })),
                report: {
                    raw_markdown: assistantMessage.content_markdown || assistantMessage.content || '',
                    markdown: parsedReport.markdown,
                    charts: parsedReport.charts,
                },
            };

            downloadBlob(
                new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
                `${toFileBase(reportTitle)}.kwati-analytics.json`
            );
            toast.success('Analytics file download started.');
        } catch {
            toast.error('Could not download the analytics file.');
        } finally {
            setIsExportingAnalytics(false);
        }
    };

    const handleDownloadPresentation = async () => {
        if (!assistantMessage) {
            return;
        }

        setIsExportingPresentation(true);

        try {
            const response = await fetch(`/api/chat/analytics/conversations/${conversationId}/export`, {
                method: 'GET',
                headers: {
                    ...authHeaders(),
                },
            });

            if (!response.ok) {
                throw new Error('Could not generate the PowerPoint report.');
            }

            const blob = await response.blob();
            const disposition = response.headers.get('Content-Disposition') ?? '';
            const filename = extractFilename(disposition) || `${toFileBase(reportTitle)}.pptx`;

            downloadBlob(blob, filename);
            toast.success('PowerPoint download started.');
        } catch {
            toast.error('Could not generate the PowerPoint report.');
        } finally {
            setIsExportingPresentation(false);
        }
    };

    return (
        <div className="min-h-full bg-[#f7f5f1] px-4 py-6 text-[#1f1b2d] dark:bg-[#090b11] dark:text-[#f3f1f8] sm:px-6 lg:px-8">
            <div className="mx-auto flex max-w-6xl flex-col gap-5">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <Link
                            to="/analytics"
                            className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm text-[#6c5f74] shadow-sm transition hover:text-[#4f35b7] dark:bg-[#141824] dark:text-[#c5bdd3] dark:shadow-[0_10px_24px_rgba(0,0,0,0.28)] dark:hover:text-[#c7b9ff]"
                        >
                            <ArrowLeft className="h-4 w-4" />
                            Back to upload
                        </Link>
                        <AppearanceToggleDropdown className="shrink-0" />
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            className="rounded-full border-[#ddd4f5] bg-white text-[#5f556d] hover:bg-[#f7f3ff] dark:border-[#312845] dark:bg-[#121722] dark:text-[#d3cade] dark:hover:bg-[#1a2030]"
                            disabled={!canExport || isExportingAnalytics}
                            onClick={() => void handleDownloadAnalyticsFile()}
                        >
                            <FileJson className="h-4 w-4" />
                            {isExportingAnalytics ? 'Preparing file...' : 'Analytics file'}
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            className="rounded-full border-[#ddd4f5] bg-white text-[#5f556d] hover:bg-[#f7f3ff] dark:border-[#312845] dark:bg-[#121722] dark:text-[#d3cade] dark:hover:bg-[#1a2030]"
                            disabled={!canExport || isExportingPresentation}
                            onClick={() => void handleDownloadPresentation()}
                        >
                            <Presentation className="h-4 w-4" />
                            {isExportingPresentation ? 'Preparing PowerPoint...' : 'Download PowerPoint'}
                        </Button>
                        <Button asChild className="rounded-full bg-[#5b36c9] px-5 text-white hover:bg-[#4e2fb0] dark:bg-[#7c63e6] dark:text-[#0b0d14] dark:hover:bg-[#937cf0]">
                            <Link to={`/c/${conversationId}`}>
                                <MessagesSquare className="h-4 w-4" />
                                Open full conversation
                            </Link>
                        </Button>
                    </div>
                </div>

                <Card className="border-[#ece5ff] bg-[linear-gradient(180deg,#ffffff_0%,#fcfaff_100%)] shadow-[0_22px_70px_rgba(92,73,152,0.06)] dark:border-[#2a2438] dark:bg-[linear-gradient(180deg,#121622_0%,#0c1018_100%)] dark:shadow-[0_28px_90px_rgba(0,0,0,0.42)]">
                    <CardHeader>
                        <div className="flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <div className="inline-flex items-center gap-2 rounded-full border border-[#e8defd] bg-[#f7f2ff] px-3 py-1 text-xs font-medium text-[#5b36c9] dark:border-[#362b4f] dark:bg-[#181f2d] dark:text-[#c9bbff]">
                                    <Sparkles className="h-3.5 w-3.5" />
                                    AI report
                                </div>
                                <CardTitle className="mt-3 text-2xl text-[#241f32] dark:text-[#f4f0ff]">{reportTitle}</CardTitle>
                                <CardDescription className="mt-2 max-w-2xl text-[#7a7184] dark:text-[#aca3bd]">
                                    Your files were processed into a structured analyst report with findings, trends, visual insights, and recommendations.
                                </CardDescription>
                            </div>
                            <div className="hidden rounded-2xl bg-[#f7f2ff] p-3 text-[#5b36c9] dark:bg-[#181f2d] dark:text-[#c9bbff] sm:flex">
                                <FileText className="h-5 w-5" />
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent>
                        {conversation.isLoading || (!assistantMessage && conversation.isFetching) ? (
                            <div className="flex min-h-[360px] flex-col items-center justify-center gap-4 rounded-[28px] border border-dashed border-[#ddd4f5] bg-[#fcfbff] text-center dark:border-[#312845] dark:bg-[#111622]">
                                <LoaderCircle className="h-8 w-8 animate-spin text-[#7c63e6]" />
                                <div>
                                    <p className="text-base font-medium text-[#241f32] dark:text-[#f4f0ff]">Generating analysis</p>
                                    <p className="mt-1 text-sm text-[#8b8298] dark:text-[#9d95ac]">The AI agent is reading your files and preparing the report.</p>
                                </div>
                            </div>
                        ) : assistantMessage ? (
                            <div className="space-y-4">
                                <div className="grid gap-3 md:grid-cols-4">
                                    <div className="rounded-2xl border border-[#efe7ff] bg-[#faf7ff] px-4 py-3 dark:border-[#302844] dark:bg-[#141a26]">
                                        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#8b8298] dark:text-[#948ca5]">
                                            <Bot className="h-3.5 w-3.5 text-[#5b36c9]" />
                                            Status
                                        </div>
                                        <p className="mt-2 text-sm font-semibold text-[#2d2541] dark:text-[#f0eafe]">Completed</p>
                                    </div>
                                    <div className="rounded-2xl border border-[#efe7ff] bg-[#faf7ff] px-4 py-3 dark:border-[#302844] dark:bg-[#141a26]">
                                        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#8b8298] dark:text-[#948ca5]">
                                            <CheckCircle2 className="h-3.5 w-3.5 text-[#5b36c9]" />
                                            Files
                                        </div>
                                        <p className="mt-2 text-sm font-semibold text-[#2d2541] dark:text-[#f0eafe]">{uploadedFiles.length || 0} uploaded</p>
                                    </div>
                                    <div className="rounded-2xl border border-[#efe7ff] bg-[#faf7ff] px-4 py-3 dark:border-[#302844] dark:bg-[#141a26]">
                                        <p className="text-xs uppercase tracking-[0.18em] text-[#8b8298] dark:text-[#948ca5]">Output</p>
                                        <p className="mt-2 text-sm font-semibold text-[#2d2541] dark:text-[#f0eafe]">Analyst report</p>
                                    </div>
                                    <div className="rounded-2xl border border-[#efe7ff] bg-[#faf7ff] px-4 py-3 dark:border-[#302844] dark:bg-[#141a26]">
                                        <p className="text-xs uppercase tracking-[0.18em] text-[#8b8298] dark:text-[#948ca5]">Sources</p>
                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                            {uploadedFiles.length > 0 ? (
                                                uploadedFiles.slice(0, 2).map((file) => (
                                                    <span key={file.id} className="rounded-full bg-white px-2.5 py-1 text-xs text-[#5c5469] dark:bg-[#1a2231] dark:text-[#d0c7dd]">
                                                        {file.name}
                                                    </span>
                                                ))
                                            ) : (
                                                <span className="text-sm font-semibold text-[#2d2541] dark:text-[#f0eafe]">Loading</span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {parsedReport.charts.length > 0 ? (
                                    <div className="grid gap-4 xl:grid-cols-2">
                                        {parsedReport.charts.map((chart, index) => (
                                            <div key={`${chart.title}-${index}`} className="rounded-[24px] border border-[#eadffd] bg-[#fffefe] p-5 dark:border-[#312845] dark:bg-[#111723]">
                                                <div className="mb-4">
                                                    <h3 className="text-base font-semibold text-[#241f32] dark:text-[#f4f0ff]">{chart.title}</h3>
                                                    {chart.description ? (
                                                        <p className="mt-1 text-sm text-[#7a7184] dark:text-[#a69db8]">{chart.description}</p>
                                                    ) : null}
                                                </div>
                                                <div className="h-[280px]">
                                                    <AnalyticsChart chart={chart} isDark={isDark} />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}

                                <div className="min-h-[420px] rounded-[28px] border border-[#eadffd] bg-white p-7 shadow-[0_12px_30px_rgba(92,73,152,0.04)] dark:border-[#312845] dark:bg-[#0f141f] dark:shadow-[0_18px_44px_rgba(0,0,0,0.3)]">
                                    <div className="mb-5 border-b border-[#f1ebff] pb-4 dark:border-[#221d31]">
                                        <h2 className="text-lg font-semibold text-[#241f32] dark:text-[#f4f0ff]">Analyst report</h2>
                                        <p className="mt-1 text-sm text-[#7a7184] dark:text-[#a69db8]">
                                            Review the structured findings, trends, limitations, and next-step recommendations below.
                                        </p>
                                    </div>

                                    <div className="[&_h1]:text-[#231c35] [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-8 [&_h2]:text-[#2e2547] [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:text-[#392d58] [&_h3]:text-base [&_h3]:font-semibold [&_p]:text-[15px] [&_p]:leading-7 [&_p]:text-[#4c4459] [&_li]:text-[15px] [&_li]:leading-7 [&_li]:text-[#4c4459] [&_strong]:text-[#241f32] dark:[&_h1]:text-[#f3eefe] dark:[&_h2]:text-[#d7ccff] dark:[&_h3]:text-[#c1b5e8] dark:[&_p]:text-[#c7c0d5] dark:[&_li]:text-[#c7c0d5] dark:[&_strong]:text-[#f8f6fc]">
                                        <MarkdownRenderer markdown={parsedReport.markdown} isLast />
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div className="flex min-h-[360px] items-center justify-center rounded-[28px] border border-dashed border-[#ddd4f5] bg-[#fcfbff] px-6 text-center text-sm text-[#8b8298] dark:border-[#312845] dark:bg-[#111622] dark:text-[#a59bb6]">
                                The report is not ready yet. This page will refresh automatically.
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}

function toFileBase(value: string): string {
    return value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        || 'analysis-report';
}

function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function extractFilename(contentDisposition: string): string | null {
    const match = contentDisposition.match(/filename="?([^";]+)"?/i);
    return match?.[1] ?? null;
}

function parseAnalyticsReport(markdown: string): { markdown: string; charts: ChartBlock[] } {
    const charts: ChartBlock[] = [];

    const cleaned = markdown.replace(/```kwati-chart\s*([\s\S]*?)```/g, (_, json: string) => {
        try {
            const parsed = JSON.parse(json.trim()) as ChartBlock;

            if (
                parsed
                && ['bar', 'line', 'pie'].includes(parsed.type)
                && Array.isArray(parsed.labels)
                && Array.isArray(parsed.series)
            ) {
                charts.push(parsed);
            }
        } catch {
            // Ignore malformed chart blocks and leave them out of the visual report.
        }

        return '';
    });

    return {
        markdown: cleaned.trim(),
        charts,
    };
}

function AnalyticsChart({ chart, isDark }: { chart: ChartBlock; isDark: boolean }) {
    const dataset = chart.labels.map((label, index) => {
        const row: Record<string, string | number> = { label };

        for (const series of chart.series) {
            row[series.name] = series.data[index] ?? 0;
        }

        return row;
    });

    const axisColor = isDark ? '#b9b2cb' : '#6b6480';
    const tooltipStyle = {
        backgroundColor: isDark ? '#111622' : '#ffffff',
        borderColor: isDark ? '#312845' : '#ece5ff',
        color: isDark ? '#f4f0ff' : '#241f32',
        borderRadius: 16,
    };
    const contentStyle = { color: isDark ? '#f4f0ff' : '#241f32' };

    if (chart.type === 'pie') {
        const pieData = chart.labels.map((label, index) => ({
            name: label,
            value: chart.series[0]?.data[index] ?? 0,
        }));

        return (
            <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                    <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={50} outerRadius={88} paddingAngle={3}>
                        {pieData.map((entry, index) => (
                            <Cell key={`${entry.name}-${index}`} fill={chartColorAt(index)} />
                        ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} labelStyle={contentStyle} itemStyle={contentStyle} />
                    <Legend wrapperStyle={{ color: axisColor }} />
                </PieChart>
            </ResponsiveContainer>
        );
    }

    if (chart.type === 'line') {
        return (
            <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dataset}>
                    <CartesianGrid stroke="rgba(148,163,184,0.18)" vertical={false} />
                    <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: axisColor, fontSize: 12 }} />
                    <YAxis tickLine={false} axisLine={false} tick={{ fill: axisColor, fontSize: 12 }} />
                    <Tooltip contentStyle={tooltipStyle} labelStyle={contentStyle} itemStyle={contentStyle} />
                    <Legend wrapperStyle={{ color: axisColor }} />
                    {chart.series.map((series, index) => (
                        <Line
                            key={series.name}
                            type="monotone"
                            dataKey={series.name}
                            stroke={chartColorAt(index)}
                            strokeWidth={3}
                            dot={{ r: 3 }}
                        />
                    ))}
                </LineChart>
            </ResponsiveContainer>
        );
    }

    return (
        <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dataset}>
                <CartesianGrid stroke="rgba(148,163,184,0.18)" vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: axisColor, fontSize: 12 }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fill: axisColor, fontSize: 12 }} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={contentStyle} itemStyle={contentStyle} />
                <Legend wrapperStyle={{ color: axisColor }} />
                {chart.series.map((series, index) => (
                    <Bar
                        key={series.name}
                        dataKey={series.name}
                        fill={chartColorAt(index)}
                        radius={[8, 8, 0, 0]}
                    >
                        {chart.series.length === 1 && dataset.map((row, rowIndex) => (
                            <Cell key={`${String(row.label)}-${rowIndex}`} fill={chartColorAt(rowIndex)} />
                        ))}
                    </Bar>
                ))}
            </BarChart>
        </ResponsiveContainer>
    );
}
