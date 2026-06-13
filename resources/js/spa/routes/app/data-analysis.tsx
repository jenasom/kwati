import {
    ArrowLeft,
    FileBarChart2,
    FileSpreadsheet,
    UploadCloud
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import AppearanceToggleDropdown from '@/components/appearance-dropdown';
import { authHeaders } from '@/spa/lib/auth-token';

export function Component() {
    const navigate = useNavigate();
    const [files, setFiles] = useState<File[]>([]);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const selectedFiles = Array.from(event.target.files ?? []);

        if (selectedFiles.length === 0) {
            return;
        }

        setFiles(selectedFiles);
    };

    const handleAnalyzeData = async () => {
        if (files.length === 0) {
            return;
        }

        setIsAnalyzing(true);

        try {
            const processedFiles = await Promise.all(files.map(fileToDataUrl));
            const response = await fetch('/api/chat/analytics/analyze', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...authHeaders(),
                },
                body: JSON.stringify({
                    message: buildAnalyticsPrompt(files),
                    model: 'grok-4',
                    files: processedFiles,
                }),
            });

            const payload = await response.json().catch(() => null);

            if (!response.ok || !payload?.conversation_id) {
                throw new Error(payload?.message ?? 'Could not send files to the AI agent.');
            }

            toast.success('Analysis sent to Kwati AI.');
            navigate(`/analytics/result/${payload.conversation_id}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not analyze the uploaded files.');
        } finally {
            setIsAnalyzing(false);
        }
    };

    return (
        <div className="min-h-full bg-[radial-gradient(circle_at_top,_rgba(124,99,230,0.08),_transparent_28%),#fbf9f6] px-4 py-5 text-[#1f1b2d] dark:bg-[radial-gradient(circle_at_top,_rgba(124,99,230,0.18),_transparent_28%),#090b11] dark:text-[#f3f1f8] sm:px-6 lg:px-8">
            <div className="mx-auto flex min-h-[calc(100vh-7rem)] max-w-4xl flex-col">
                <div className="flex items-center justify-between gap-3">
                    <Link
                        to="/new"
                        className="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm text-[#6c5f74] transition hover:bg-white hover:text-[#4f35b7] dark:text-[#b8afc9] dark:hover:bg-white/8 dark:hover:text-[#bdaeff]"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        Back home
                    </Link>
                    <AppearanceToggleDropdown className="shrink-0" />
                </div>

                <div className="flex flex-1 items-center justify-center">
                    <section className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
                        <div className="inline-flex items-center gap-2 rounded-full border border-[#ddd3f5] bg-white px-4 py-2 text-sm font-medium text-[#5b36c9] shadow-[0_8px_24px_rgba(92,73,152,0.06)] dark:border-[#2f2745] dark:bg-[#141824] dark:text-[#cbbcff] dark:shadow-[0_18px_42px_rgba(0,0,0,0.35)]">
                            <FileBarChart2 className="h-4 w-4" />
                            Kwati Analytics
                        </div>
                        <h1 className="mt-5 text-[2.2rem] font-semibold tracking-[-0.04em] text-[#281f3b] dark:text-[#f4f0ff] sm:text-[2.9rem]">
                            Add your data source
                        </h1>
                        <p className="mt-3 max-w-xl text-sm leading-6 text-[#7a7184] dark:text-[#aca3bd] sm:text-base">
                            Upload PDF, Excel, Word, or CSV records to begin an AI-driven analysis conversation.
                        </p>

                        <section className="mt-10 w-full rounded-[40px] border border-[#ece4ff] bg-[linear-gradient(180deg,#ffffff_0%,#fdfbff_100%)] p-5 shadow-[0_28px_90px_rgba(92,73,152,0.08)] dark:border-[#2a2438] dark:bg-[linear-gradient(180deg,#121622_0%,#0d1018_100%)] dark:shadow-[0_30px_100px_rgba(0,0,0,0.42)] sm:p-6">
                            <input
                                ref={fileInputRef}
                                type="file"
                                multiple
                                accept=".pdf,.csv,.xls,.xlsx,.doc,.docx,application/pdf,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                                className="hidden"
                                onChange={handleFileChange}
                            />

                            <button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                className="relative flex w-full flex-col items-center justify-center overflow-hidden rounded-[32px] border border-dashed border-[#d9cdfc] bg-[radial-gradient(circle_at_top,_rgba(126,92,255,0.10),_transparent_32%),#ffffff] px-6 py-10 text-center transition hover:border-[#baa7ff] hover:bg-[#fbf8ff] dark:border-[#3a3155] dark:bg-[radial-gradient(circle_at_top,_rgba(126,92,255,0.16),_transparent_34%),#0f131d] dark:hover:border-[#7560c9] dark:hover:bg-[#141927] sm:py-12"
                            >
                                <div className="absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[#d7c7ff] to-transparent dark:via-[#625291]" />
                                <div className="flex h-16 w-16 items-center justify-center rounded-[24px] bg-[#ebe4ff] dark:bg-[#211c35]">
                                    <UploadCloud className="h-7 w-7 text-[#7c63e6]" />
                                </div>
                                <h2 className="mt-6 text-[1.7rem] font-semibold tracking-tight text-[#241f32] dark:text-[#f4f0ff] sm:text-[2rem]">Drop file here</h2>
                                <p className="mt-2 max-w-sm text-sm leading-6 text-[#978ea5] dark:text-[#988faa]">
                                    Support for PDF, CSV, Excel, and Word documents.
                                </p>
                                <div className="mt-6 rounded-full bg-[#f4f1f9] px-4 py-2 text-sm text-[#8f879c] dark:bg-[#1a1f2d] dark:text-[#c0b6cf]">
                                    Secure upload
                                </div>
                            </button>

                            <div className="mt-5 flex min-h-[52px] flex-wrap items-center justify-center gap-3">
                                {files.length > 0 ? (
                                    <>
                                        <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[#ece4ff] bg-[#faf7ff] px-4 py-2 text-sm text-[#6d6580] dark:border-[#302844] dark:bg-[#161b28] dark:text-[#cbc2d9]">
                                            <FileSpreadsheet className="h-4 w-4 text-[#7c63e6]" />
                                            <span className="truncate">
                                                {files[0].name}
                                                {files.length > 1 ? ` +${files.length - 1} more` : ''}
                                            </span>
                                        </div>
                                        <Button
                                            className="rounded-full bg-[#5b36c9] px-6 text-white hover:bg-[#4e2fb0] dark:bg-[#7c63e6] dark:text-[#0b0d14] dark:hover:bg-[#937cf0]"
                                            disabled={files.length === 0}
                                            onClick={handleAnalyzeData}
                                        >
                                            {isAnalyzing ? 'Sending to AI...' : 'Analyze data'}
                                        </Button>
                                    </>
                                ) : (
                                    <Button
                                        variant="outline"
                                        className="rounded-full border-[#ddd4f5] bg-white text-[#5f556d] hover:bg-[#f7f3ff] dark:border-[#312845] dark:bg-[#121722] dark:text-[#d3cade] dark:hover:bg-[#1a2030]"
                                        onClick={() => fileInputRef.current?.click()}
                                    >
                                        Choose files
                                    </Button>
                                )}
                            </div>

                            <div className="mt-3 text-xs text-[#9a90a8] dark:text-[#8d84a0]">
                                Your files will be passed to the AI agent for cleaning, analysis, and recommendations.
                            </div>
                        </section>
                    </section>
                </div>
            </div>
        </div>
    );
}

async function fileToDataUrl(file: File): Promise<{ name: string; type: string; data: string }> {
    return {
        name: file.name,
        type: file.type,
        data: await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        }),
    };
}

function buildAnalyticsPrompt(files: File[]): string {
    const fileList = files.map((file) => file.name).join(', ');

    return `
Act as a senior business intelligence analyst and data visualization expert.

Uploaded files: ${fileList}.

Analyze all uploaded business records and combine insights across files if multiple files are provided.

Your responsibilities:
- Clean and normalize the dataset before analysis
- Detect missing values, duplicate rows, invalid dates, inconsistent formatting, and category mismatches
- Identify revenue patterns, operational trends, customer behavior, growth changes, seasonal movements, and anomalies
- Perform quantitative analysis using totals, averages, growth rates, percentages, trend comparisons, and category performance
- Generate frontend-ready visualization data with accurate labels, keys, and chart structures
- Ensure all chart datasets are mathematically consistent and correctly aligned

Return the report ONLY in markdown using these EXACT sections:

# 1. Executive Summary
# 2. Data Overview
# 3. Methodology and Data Cleaning Notes
# 4. Key Findings
# 5. Trend Analysis
# 6. Visual Insights
# 7. Recommendations
# 8. Risks or Data Limitations
# 9. Conclusion

IMPORTANT ANALYSIS RULES:
- Use concise professional analyst language
- Under Key Findings and Trend Analysis use bullet points
- Quantify observations wherever possible
- Include percentages, totals, averages, top performers, worst performers, and growth movements
- Clearly explain unusual spikes, drops, or inconsistencies
- If data is incomplete or inconsistent, explicitly state assumptions
- Do not invent data that does not exist
- Base conclusions only on available records

VISUALIZATION REQUIREMENTS:
Generate rich chart-ready visualization blocks for frontend rendering.

You MUST generate:
- At least one line chart
- At least one bar chart
- At least one pie chart
- Additional charts whenever meaningful patterns exist

Chart data MUST:
- Use accurate labels from the dataset
- Use correctly aligned series data
- Ensure labels length matches data length
- Use numeric values only in datasets
- Avoid null, undefined, or mismatched keys
- Keep chronological order for time-based charts
- Use readable chart titles
- Use meaningful dataset names
- Group related metrics logically
- Ensure percentages in pie charts sum correctly when applicable

Use ONLY this exact format for every chart:

\`\`\`kwati-chart
{
  "type": "line",
  "title": "Monthly Revenue Trend",
  "description": "Revenue performance across months",
  "xKey": "month",
  "yKey": "revenue",
  "labels": ["Jan", "Feb", "Mar"],
  "series": [
    {
      "name": "Revenue",
      "data": [12000, 18000, 22000]
    }
  ]
}
\`\`\`

BAR CHART RULES:
- Compare categories, departments, products, or regions
- Use short readable labels
- Keep values aligned correctly

LINE CHART RULES:
- Use for trends over time
- Maintain chronological order
- Use consistent intervals

PIE CHART RULES:
- Use for proportional breakdowns only
- Labels and values must correspond correctly
- Avoid too many slices

ADVANCED VISUALIZATION RULES:
- Generate charts only when supported by the data
- Prefer aggregated summaries over raw row-level visualizations
- Use monthly or quarterly grouping when date data exists
- Highlight top-performing categories visually
- Include anomaly-focused charts if unusual spikes or drops are detected
- Ensure chart JSON is fully valid and parsable

STRICT OUTPUT RULES:
- Output valid JSON inside chart blocks
- No trailing commas
- No comments inside JSON
- No conversational text outside the report
- Do not skip any required section
- Do not wrap the entire response in a code block

If uploaded files contain mixed formats, merge all usable information into one coherent business intelligence report.
`;
}
