import type { ChatAttachment, ChatToolRun, Message } from '@/types/chat';
import { AlertCircle, ArrowDown, Bot, Code2, Megaphone, Palette, Search, Sparkles } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import ChatInput from '@/spa/components/SpaChatInput';
import ChatMessageRenderer from '@/spa/components/ChatMessageRenderer';
import { apiRequest } from '@/spa/lib/api';
import { authHeaders } from '@/spa/lib/auth-token';
import { getChatTransport } from '@/spa/lib/chat-transport';
import { subscribeToPrivateChannel } from '@/spa/lib/realtime';

type PowerPointDesign = 'business_blue' | 'boardroom' | 'corporate' | 'creative' | 'editorial' | 'tech_grid' | 'financial_clean' | 'minimalist' | 'dark' | 'warm' | 'mixed';

type ChatState = {
    messages: Message[];
    conversationId: string | null;
    streamingMessageId: string | null;
};

type ChatAction =
    | { type: 'hydrate'; conversationId: string | null; messages: Message[] }
    | { type: 'user.append'; message: Message }
    | { type: 'assistant.create'; message: Message; conversationId?: string | null; replace?: boolean }
    | { type: 'assistant.delta'; messageId: string; content: string }
    | { type: 'attachment.add'; messageId: string; attachment: ChatAttachment }
    | { type: 'tool.sync'; messageId: string; toolRun: ChatToolRun }
    | { type: 'assistant.complete'; messageId: string; content?: string; attachments?: ChatAttachment[] }
    | { type: 'assistant.fail'; messageId: string; error: string };

function mergeAttachments(existing: ChatAttachment[], incoming: ChatAttachment): ChatAttachment[] {
    const matchIndex = existing.findIndex((attachment) => {
        if (incoming.id && attachment.id === incoming.id) {
            return true;
        }

        if (
            attachment.kind === incoming.kind
            && attachment.name
            && incoming.name
            && attachment.name === incoming.name
            && (attachment.mime_type ?? null) === (incoming.mime_type ?? null)
        ) {
            return true;
        }

        return Boolean(
            attachment.kind === incoming.kind
            && attachment.url
            && incoming.url
            && attachment.url === incoming.url
        );
    });

    if (matchIndex === -1) {
        return [...existing, incoming];
    }

    return existing.map((attachment, index) =>
        index === matchIndex ? { ...attachment, ...incoming } : attachment
    );
}

function reducer(state: ChatState, action: ChatAction): ChatState {
    switch (action.type) {
        case 'hydrate':
            return { ...state, conversationId: action.conversationId, messages: action.messages, streamingMessageId: null };
        case 'user.append':
            return { ...state, messages: [...state.messages, action.message] };
        case 'assistant.create': {
            const baseMessages = state.messages.filter((m) => m.id !== action.message.id);
            return {
                ...state,
                conversationId: action.conversationId ?? state.conversationId,
                messages: [...baseMessages, action.message],
                streamingMessageId: action.message.id,
            };
        }
        case 'assistant.delta':
            return {
                ...state,
                messages: state.messages.map((m) =>
                    m.id === action.messageId
                        ? { ...m, content: (m.content || '') + action.content, content_markdown: (m.content_markdown || '') + action.content, isStreaming: true }
                        : m
                ),
            };
        case 'attachment.add':
            return {
                ...state,
                messages: state.messages.map((m) =>
                    m.id === action.messageId
                        ? { ...m, attachments: mergeAttachments(m.attachments || [], action.attachment) }
                        : m
                ),
            };
        case 'tool.sync':
            return {
                ...state,
                messages: state.messages.map((message) => {
                    if (message.id !== action.messageId) {
                        return message;
                    }

                    const nextToolRuns = [
                        ...(message.tool_runs ?? []).filter((toolRun) => toolRun.id !== action.toolRun.id),
                        action.toolRun,
                    ].sort((left, right) => {
                        const leftTime = left.created_at ? new Date(left.created_at).getTime() : 0;
                        const rightTime = right.created_at ? new Date(right.created_at).getTime() : 0;

                        return leftTime - rightTime;
                    });

                    return {
                        ...message,
                        tool_runs: nextToolRuns,
                    };
                }),
            };
        case 'assistant.complete':
            return {
                ...state,
                messages: state.messages.map((m) =>
                    m.id === action.messageId
                        ? {
                              ...m,
                              content: action.content ?? m.content,
                              content_markdown: action.content ?? m.content_markdown,
                              attachments: action.attachments ?? m.attachments,
                              isStreaming: false,
                              status: 'completed',
                          }
                        : m
                ),
                streamingMessageId: null,
            };
        case 'assistant.fail':
            return {
                ...state,
                messages: state.messages.map((m) =>
                    m.id === action.messageId
                        ? { ...m, isStreaming: false, status: 'failed', error_message: action.error }
                        : m
                ),
                streamingMessageId: null,
            };
        default:
            return state;
    }
}

const CHAT_FOCUS_STORAGE_KEY = 'kwati-chat-focus';

const FOCUS_OPTIONS = [
    { value: 'general', label: 'Default', description: 'General-purpose help across writing, planning, problem-solving, and everyday work.', icon: Sparkles },
    { value: 'coding', label: 'Coding', description: 'Engineering, debugging, architecture, and implementation help.', icon: Code2 },
    { value: 'design', label: 'Design', description: 'UI, UX, product flows, layouts, and visual direction.', icon: Palette },
    { value: 'research', label: 'Research', description: 'Analysis, synthesis, fact-finding, and structured insights.', icon: Search },
    { value: 'marketing', label: 'Marketing', description: 'Campaigns, messaging, growth ideas, and content strategy.', icon: Megaphone },
] as const;

type ChatFocus = typeof FOCUS_OPTIONS[number]['value'];

const POWERPOINT_LOGO_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml']);

async function fileToDataUrl(file: File): Promise<{ name: string; type: string; data: string }> {
    const normalizedFile = await normalizeImageForPowerPoint(file);

    return {
        name: normalizedFile.name,
        type: normalizedFile.type,
        data: await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(normalizedFile);
        }),
    };
}

async function normalizeImageForPowerPoint(file: File): Promise<File> {
    if (!file.type.startsWith('image/') || POWERPOINT_LOGO_IMAGE_TYPES.has(file.type)) {
        return file;
    }

    try {
        const pngBlob = await convertImageFileToPng(file);
        const normalizedName = file.name.replace(/\.[^.]+$/, '') || 'logo';

        return new File([pngBlob], `${normalizedName}.png`, {
            type: 'image/png',
            lastModified: file.lastModified,
        });
    } catch {
        return file;
    }
}

async function convertImageFileToPng(file: File): Promise<Blob> {
    const objectUrl = URL.createObjectURL(file);

    try {
        const image = new Image();
        image.decoding = 'async';
        image.src = objectUrl;

        await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error('Could not decode uploaded image.'));
        });

        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;

        const context = canvas.getContext('2d');
        if (!context || canvas.width <= 0 || canvas.height <= 0) {
            throw new Error('Could not prepare image conversion.');
        }

        context.drawImage(image, 0, 0);

        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) {
                    resolve(blob);
                    return;
                }

                reject(new Error('Could not convert uploaded image.'));
            }, 'image/png');
        });
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

type StreamPayload = {
    event?: string;
    conversation_id?: string;
    message_id?: string;
    [key: string]: unknown;
};

function appendPowerPointDesignPreference(prompt: string, selectedDesigns: PowerPointDesign[]): string {
    if (selectedDesigns.length === 0) {
        return prompt;
    }

    const designSentence = selectedDesigns.length === 1
        ? selectedDesigns[0]
        : `${selectedDesigns.slice(0, -1).join(', ')} and ${selectedDesigns[selectedDesigns.length - 1]}`;

    const instruction = `If you create a PowerPoint presentation for this request, use these design styles: ${designSentence}.`;

    return prompt.trim() === '' ? instruction : `${prompt}\n\n${instruction}`;
}

function appendChatFocusPreference(prompt: string, selectedFocus: ChatFocus | null): string {
    if (!selectedFocus) {
        return prompt;
    }

    const focus = FOCUS_OPTIONS.find((option) => option.value === selectedFocus);
    if (!focus || focus.value === 'general') {
        return prompt;
    }

    const instruction = `The user's current workspace focus is ${focus.label.toLowerCase()}. Prioritize ${focus.description.toLowerCase()} Tailor your response accordingly.`;

    return prompt.trim() === '' ? instruction : `${instruction}\n\nUser request:\n${prompt}`;
}

function shouldRedirectToAnalytics(prompt: string, hasFiles: boolean): boolean {
    if (hasFiles) {
        return false;
    }

    const normalized = prompt.toLowerCase();
    const analyticsIntent = /\b(analy[sz]e|analysis|analytics|dashboard|report|insights?)\b/;
    const dataContext = /\b(data|dataset|csv|excel|spreadsheet|pdf|document|documents|file|files|upload|uploads|sales|revenue|metrics|kpi|inventory|financial)\b/;

    return analyticsIntent.test(normalized) && dataContext.test(normalized);
}

export default function SpaChatInterface({
    isAuthenticated,
    initialMessages = [],
    initialConversationId = null,
    userName,
}: {
    isAuthenticated: boolean;
    initialMessages?: Message[];
    initialConversationId?: string | null;
    userName?: string;
}) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [state, dispatch] = useReducer(reducer, {
        messages: initialMessages,
        conversationId: initialConversationId,
        streamingMessageId: null,
    });
    const [isLoading, setIsLoading] = useState(false);
    const [mode, setMode] = useState<'text' | 'image'>('text');
    const [files, setFiles] = useState<File[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [showScrollBtn, setShowScrollBtn] = useState(false);
    const [userScrolledUp, setUserScrolledUp] = useState(false);
    const [powerPointDesigns, setPowerPointDesigns] = useState<PowerPointDesign[]>([]);
    const [draftFocus, setDraftFocus] = useState<ChatFocus>('general');
    const [appliedFocus, setAppliedFocus] = useState<ChatFocus | null>('general');
    const [showFocusSetup, setShowFocusSetup] = useState(true);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const chatTransport = getChatTransport();

    const isNearBottom = () => {
        const el = scrollRef.current;
        if (!el) return true;
        return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };

    const scrollToBottom = (smooth = true) => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
        setShowScrollBtn(false);
        setUserScrolledUp(false);
    };

    const handleScroll = useCallback(() => {
        const near = isNearBottom();
        setShowScrollBtn(!near);
        if (near) setUserScrolledUp(false);
        else setUserScrolledUp(true);
    }, []);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        el.addEventListener('scroll', handleScroll, { passive: true });
        return () => el.removeEventListener('scroll', handleScroll);
    }, [handleScroll]);

    useEffect(() => {
        dispatch({ type: 'hydrate', conversationId: initialConversationId, messages: initialMessages });
    }, [initialConversationId, initialMessages]);

    useEffect(() => {
        if (typeof window === 'undefined') {
            return;
        }

        const storedFocus = window.localStorage.getItem(CHAT_FOCUS_STORAGE_KEY) as ChatFocus | null;
        const isValidFocus = storedFocus && FOCUS_OPTIONS.some((option) => option.value === storedFocus);
        const nextFocus = isValidFocus ? storedFocus : 'general';

        setDraftFocus(nextFocus);
        setAppliedFocus(nextFocus);
        setShowFocusSetup(!isValidFocus);
    }, []);

    // Instant scroll when loading a conversation
    useEffect(() => {
        scrollToBottom(false);
        setUserScrolledUp(false);
    }, [initialConversationId, initialMessages]);

    // Smart auto-scroll: only follow bottom if user hasn't scrolled up
    useEffect(() => {
        if (!userScrolledUp) {
            scrollToBottom(true);
        }
    }, [state.messages.length, userScrolledUp]);

    const syncConversation = useCallback(async (conversationId: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const response = await apiRequest<{ conversation: { id: string; messages: any[] } }>(
            `/api/chat/conversations/${conversationId}`
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const mappedMessages: Message[] = response.conversation.messages.map((m: any) => ({
            id: m.id,
            conversation_id: m.conversation_id,
            role: m.role,
            status: m.status,
            provider: m.provider,
            model: m.model,
            type: m.type,
            content: m.content_markdown,
            content_markdown: m.content_markdown,
            content_text: m.content_text,
            created_at: m.created_at,
            attachments: m.attachments ?? [],
            tool_runs: m.tool_runs ?? [],
        }));

        dispatch({ type: 'hydrate', conversationId, messages: mappedMessages });

        const hasStreamingMessage = mappedMessages.some((message) => message.status === 'streaming');
        if (!hasStreamingMessage) {
            setIsLoading(false);
        }
    }, []);

    const handleStreamEvent = useCallback(async (eventName: string, payload: StreamPayload) => {
        const messageId = typeof payload.message_id === 'string' ? payload.message_id : null;
        const conversationId = typeof payload.conversation_id === 'string'
            ? payload.conversation_id
            : state.conversationId;

        if (eventName === 'message.created' && payload.message && typeof payload.message === 'object') {
            const message = payload.message as Message;

            if (conversationId && !state.conversationId) {
                history.replaceState({}, '', `/c/${conversationId}`);
            }

            dispatch({
                type: 'assistant.create',
                message: {
                    id: message.id,
                    conversation_id: message.conversation_id,
                    role: message.role,
                    status: message.status ?? 'streaming',
                    provider: message.provider,
                    model: message.model,
                    type: message.type,
                    content: message.content_markdown ?? '',
                    content_markdown: message.content_markdown ?? '',
                    content_text: message.content_text ?? '',
                    attachments: message.attachments ?? [],
                    tool_runs: message.tool_runs ?? [],
                    isStreaming: true,
                },
                conversationId,
                replace: Boolean(payload.replace),
            });
        }

        if (eventName === 'message.delta' && messageId) {
            dispatch({ type: 'assistant.delta', messageId, content: String(payload.content ?? '') });
        }

        if ((eventName === 'tool.started' || eventName === 'tool.completed' || eventName === 'tool.failed') && messageId) {
            if (payload.tool_run && typeof payload.tool_run === 'object') {
                dispatch({ type: 'tool.sync', messageId, toolRun: payload.tool_run as ChatToolRun });
            }
        }

        if (eventName === 'attachment.created' && messageId && payload.attachment && typeof payload.attachment === 'object') {
            dispatch({ type: 'attachment.add', messageId, attachment: payload.attachment as ChatAttachment });
        }

        if (eventName === 'message.completed' && messageId) {
            dispatch({
                type: 'assistant.complete',
                messageId,
                content: typeof payload.content === 'string' ? payload.content : undefined,
            });
            setIsLoading(false);
            if (conversationId) {
                await syncConversation(conversationId);
                void queryClient.invalidateQueries({ queryKey: ['spa', 'conversations'] });
            }
            void queryClient.invalidateQueries({ queryKey: ['spa', 'subscription', 'usage', 'layout'] });
        }

        if (eventName === 'message.failed') {
            const error = String(payload.error ?? 'Request failed');
            if (messageId) {
                dispatch({ type: 'assistant.fail', messageId, error });
            }
            setError(error);
            setIsLoading(false);
            if (conversationId) {
                await syncConversation(conversationId);
            }
        }
    }, [queryClient, state.conversationId, syncConversation]);

    const readEventStream = useCallback(async (response: Response) => {
        if (!response.ok || !response.body) {
            throw new Error(`Streaming request failed (${response.status})`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                break;
            }

            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() ?? '';

            for (const frame of frames) {
                const lines = frame.split('\n');
                let eventName = 'message';
                const dataLines: string[] = [];

                for (const line of lines) {
                    if (line.startsWith('event:')) {
                        eventName = line.slice(6).trim();
                    } else if (line.startsWith('data:')) {
                        dataLines.push(line.slice(5).trim());
                    }
                }

                if (dataLines.length === 0) {
                    continue;
                }

                const rawData = dataLines.join('\n');
                let payload: StreamPayload = {};

                try {
                    payload = JSON.parse(rawData) as StreamPayload;
                } catch {
                    continue;
                }

                await handleStreamEvent(eventName, payload);
            }
        }
    }, [handleStreamEvent]);

    const handleRealtimeEvent = useCallback(async (eventName: string, payload: StreamPayload) => {
        await handleStreamEvent(eventName, payload);

        if (eventName === 'conversation.updated') {
            void queryClient.invalidateQueries({ queryKey: ['spa', 'conversations'] });
        }
    }, [handleStreamEvent, queryClient]);

    useEffect(() => {
        if (chatTransport !== 'ws' || !state.conversationId) {
            return;
        }

        return subscribeToPrivateChannel(
            `conversation.${state.conversationId}`,
            (eventName, payload) => {
                void handleRealtimeEvent(eventName, payload);
            },
            {
                onSubscribed: () => {
                    void syncConversation(state.conversationId!);
                },
                onError: () => {
                    setError('Realtime connection failed. Refresh to resync this chat.');
                },
            },
        );
    }, [chatTransport, handleRealtimeEvent, state.conversationId, syncConversation]);


    const sendMessage = useCallback(async (prompt: string, type: 'text' | 'image', attachedFiles?: File[]) => {
        setError(null);
        setIsLoading(true);
        document.dispatchEvent(new CustomEvent('kwati:message-sent'));
        const promptWithFocus = appendChatFocusPreference(prompt, appliedFocus);
        const promptWithDesigns = appendPowerPointDesignPreference(promptWithFocus, powerPointDesigns);

        dispatch({
            type: 'user.append',
            message: {
                id: `user-${Date.now()}`,
                role: 'user',
                content: prompt,
                content_markdown: prompt,
                content_text: prompt,
                type,
                attachments: attachedFiles?.map((file) => ({
                    id: `${file.name}-${file.size}`,
                    kind: file.type.startsWith('image/') ? 'image' : 'file',
                    name: file.name,
                    mime_type: file.type,
                    size: file.size,
                })) ?? [],
            },
        });

        const processedFiles = await Promise.all((attachedFiles || []).map(fileToDataUrl));
        const hasImageUpload = processedFiles.some((file) => file.type.startsWith('image/'));
        const selectedModel = hasImageUpload ? 'grok-4' : 'grok-4-fast-non-reasoning';

        if (chatTransport === 'ws') {
            const response = await fetch('/api/chat/messages', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders() },
                body: JSON.stringify({
                    conversation_id: state.conversationId,
                    message: promptWithDesigns,
                    type,
                    model: selectedModel,
                    files: processedFiles,
                }),
            });

            if (!response.ok) {
                setIsLoading(false);
                setError('Could not send message. Please try again.');
                return;
            }

            const payload = await response.json();
            const conversationId = payload.conversation_id as string | null;

            if (conversationId && !state.conversationId) {
                history.replaceState({}, '', `/c/${conversationId}`);
            }

            if (payload.assistant_message && conversationId) {
                dispatch({
                    type: 'assistant.create',
                    message: {
                        id: payload.assistant_message.id,
                        conversation_id: conversationId,
                        role: 'assistant',
                        status: 'streaming',
                        provider: payload.assistant_message.provider,
                        model: payload.assistant_message.model,
                        content: '',
                        content_markdown: '',
                        attachments: [],
                        tool_runs: payload.assistant_message.tool_runs ?? [],
                        isStreaming: true,
                    },
                    conversationId,
                });
            }

            setFiles([]);
            return;
        }

        try {
            const response = await fetch('/api/chat/messages/stream', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...authHeaders() },
                body: JSON.stringify({
                    conversation_id: state.conversationId,
                    message: promptWithDesigns,
                    type,
                    model: selectedModel,
                    files: processedFiles,
                }),
            });

            if (!response.ok) {
                setIsLoading(false);
                setError('Could not send message. Please try again.');
                return;
            }

            await readEventStream(response);
            setFiles([]);
        } catch (streamError) {
            setIsLoading(false);
            setError(streamError instanceof Error ? streamError.message : 'Could not send message. Please try again.');
        }
    }, [appliedFocus, chatTransport, powerPointDesigns, readEventStream, state.conversationId]);

    const handleSubmit = useCallback(async (event: FormEvent, type: 'text' | 'image', attachedFiles?: File[]) => {
        event.preventDefault();
        const rawPrompt = inputRef.current?.value?.trim() ?? '';
        const hasFiles = (attachedFiles?.length ?? 0) > 0;
        if ((!rawPrompt && !hasFiles) || isLoading) return;
        const prompt = rawPrompt || (
            attachedFiles?.some((file) => file.type.startsWith('image/'))
                ? 'Please analyze the uploaded image.'
                : 'Please review the attached file.'
        );

        if (!state.conversationId && shouldRedirectToAnalytics(prompt, hasFiles)) {
            navigate('/analytics');
            return;
        }

        if (inputRef.current) {
            inputRef.current.value = '';
            inputRef.current.style.height = 'auto';
        }

        await sendMessage(prompt, type, attachedFiles);
    }, [isLoading, navigate, sendMessage, state.conversationId]);

    const togglePowerPointDesign = useCallback((design: PowerPointDesign, checked: boolean) => {
        setPowerPointDesigns((current) => {
            if (checked) {
                if (design === 'mixed') {
                    return ['mixed'];
                }

                return [...current.filter((item) => item !== 'mixed' && item !== design), design];
            }

            return current.filter((item) => item !== design);
        });
    }, []);

    const handleApplyFocus = useCallback(() => {
        setAppliedFocus(draftFocus);
        setShowFocusSetup(false);

        if (typeof window !== 'undefined') {
            window.localStorage.setItem(CHAT_FOCUS_STORAGE_KEY, draftFocus);
        }
    }, [draftFocus]);

    const handleRegenerate = useCallback(async (messageId: string) => {
        setError(null);
        setIsLoading(true);

        if (chatTransport === 'ws') {
            const response = await fetch(`/api/chat/messages/${messageId}/regenerate`, {
                method: 'POST',
                headers: { Accept: 'application/json', ...authHeaders() },
            });

            if (!response.ok) {
                setError('Could not regenerate message.');
                setIsLoading(false);
                return;
            }

            const payload = await response.json();

            dispatch({
                type: 'assistant.create',
                message: {
                    id: payload.assistant_message.id,
                    conversation_id: payload.conversation_id || state.conversationId || undefined,
                    role: 'assistant',
                    status: 'streaming',
                    content: '',
                    content_markdown: '',
                    attachments: [],
                    tool_runs: payload.assistant_message.tool_runs ?? [],
                    isStreaming: true,
                },
                replace: true,
            });

            return;
        }

        try {
            const response = await fetch(`/api/chat/messages/${messageId}/regenerate/stream`, {
                method: 'POST',
                headers: { Accept: 'text/event-stream', ...authHeaders() },
            });

            if (!response.ok) {
                setError('Could not regenerate message.');
                setIsLoading(false);
                return;
            }

            await readEventStream(response);
        } catch (streamError) {
            setIsLoading(false);
            setError(streamError instanceof Error ? streamError.message : 'Could not regenerate message.');
        }
    }, [chatTransport, readEventStream, state.conversationId]);

    const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            handleSubmit(event as unknown as FormEvent, mode, files);
        }
    }, [files, handleSubmit, mode]);

    // Wire suggestion chip clicks into the input
    useEffect(() => {
        const handler = (e: Event) => {
            const text = (e as CustomEvent<string>).detail;
            if (!text || !inputRef.current) return;
            inputRef.current.value = text;
            inputRef.current.focus();
            inputRef.current.dispatchEvent(new Event('input', { bubbles: true }));
        };
        document.addEventListener('kwati:suggestion', handler);
        return () => document.removeEventListener('kwati:suggestion', handler);
    }, []);

    const welcome = useMemo(() => state.messages.length === 0, [state.messages.length]);
    const firstName = userName?.split(' ')[0];
    const appliedFocusMeta = appliedFocus ? FOCUS_OPTIONS.find((option) => option.value === appliedFocus) ?? null : null;

    return (
        <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">

            {/* ── Scrollable message area ── */}
            <div
                ref={scrollRef}
                className={cn(
                    'min-h-0 flex-1 overflow-y-auto overscroll-contain pt-6 custom-scrollbar',
                    welcome ? 'pb-8' : 'pb-40 md:pb-44'
                )}
            >
                <div className={cn('mx-auto w-full max-w-2xl px-4', welcome && 'flex min-h-full flex-col justify-center')}>

                    {/* Welcome screen */}
                    {welcome && (
                        <div className="flex flex-col items-center justify-center gap-7 py-6 text-center">
                            <div className="space-y-4">
                                <div className="flex items-center justify-center">
                                    <div className="flex items-center px-2 py-2">
                                        <img
                                            src="/logo.png"
                                            alt="Kwati logo"
                                            className="h-10 w-auto max-w-[220px] object-contain sm:h-12 sm:max-w-[260px]"
                                            draggable={false}
                                        />
                                    </div>
                                </div>
                                <p className="text-base text-muted-foreground">
                                    {firstName ? `Your AI for everything, ${firstName}. Ask, create, build.` : 'Your AI for everything. Ask, create, build.'}
                                </p>
                                {appliedFocusMeta ? (
                                    <div className="flex justify-center gap-2">
                                        <Badge variant="outline" className="rounded-full border-border/60 bg-background/70 px-3 py-1 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                                            Focus set to {appliedFocusMeta.label}
                                        </Badge>
                                        {!showFocusSetup ? (
                                            <Button
                                                type="button"
                                                variant="outline"
                                                className="rounded-full"
                                                onClick={() => setShowFocusSetup(true)}
                                            >
                                                Change focus
                                            </Button>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>

                            <div className="w-full max-w-2xl">
                                <ChatInput
                                    files={files}
                                    handleKeyDown={handleKeyDown}
                                    isAuthenticated={isAuthenticated}
                                    is_processing={isLoading}
                                    layout="inline"
                                    mode={mode}
                                    onSend={handleSubmit}
                                    onClearPowerPointDesigns={() => setPowerPointDesigns([])}
                                    onTogglePowerPointDesign={togglePowerPointDesign}
                                    powerPointDesigns={powerPointDesigns}
                                    ref={inputRef}
                                    setFiles={setFiles}
                                    setMode={(nextMode) => setMode(nextMode as 'text' | 'image')}
                                />
                            </div>
                        </div>
                    )}

                    {/* Error banner */}
                    {error && (
                        <Alert className="mb-6 rounded-xl border-destructive/30 bg-destructive/8" variant="destructive">
                            <AlertCircle className="h-4 w-4" />
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    )}

                    {!welcome && appliedFocusMeta ? (
                        <div className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-border/50 bg-card/45 px-4 py-3">
                            <div className="min-w-0">
                                <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Current focus</p>
                                <p className="mt-1 text-sm font-semibold text-foreground">{appliedFocusMeta.label}</p>
                                <p className="mt-1 text-xs text-muted-foreground">New prompts in this chat are guided by this workspace focus.</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <Badge variant="outline" className="rounded-full border-[#6f4cff]/30 bg-[#6f4cff]/8 px-3 py-1 text-[#7c5cff]">
                                    AI tuned
                                </Badge>
                                <Button type="button" variant="outline" className="rounded-full" onClick={() => setShowFocusSetup(true)}>
                                    Change focus
                                </Button>
                            </div>
                        </div>
                    ) : null}

                    {/* Messages */}
                    <div className="space-y-8">
                        {state.messages.map((message, index) => (
                            <ChatMessageRenderer
                                key={message.id}
                                message={message}
                                onRegenerate={message.role === 'assistant' ? handleRegenerate : undefined}
                                isLast={index === state.messages.length - 1}
                            />
                        ))}

                        {/* Skeleton while waiting for first SSE token */}
                        {isLoading && !state.streamingMessageId && (
                            <div className="flex gap-3 animate-pulse">
                                <div className="mt-0.5 h-7 w-7 flex-shrink-0 rounded-full bg-muted/40" />
                                <div className="flex-1 space-y-2 py-1">
                                    <div className="h-2.5 w-3/4 rounded-full bg-muted/30" />
                                    <div className="h-2.5 w-1/2 rounded-full bg-muted/30" />
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="h-1" />
                </div>
            </div>

            {/* Scroll-to-bottom button */}
            {showScrollBtn && (
                <div className="pointer-events-none absolute bottom-36 left-0 right-0 z-20 flex justify-center">
                    <button
                        type="button"
                        onClick={() => scrollToBottom(true)}
                        className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border/60 bg-[#2a2a2a] px-3.5 py-2 text-xs font-medium text-muted-foreground shadow-lg backdrop-blur-sm transition-all hover:bg-[#333333] hover:text-foreground hover:border-border active:scale-95"
                    >
                        <ArrowDown className="h-3.5 w-3.5" />
                        Scroll to bottom
                    </button>
                </div>
            )}

            {/* Guest notice */}
            {!isAuthenticated && (
                <div className="pointer-events-none absolute bottom-36 left-0 right-0 z-10 flex justify-center px-4">
                    <div className="rounded-full border border-border/40 bg-background/90 px-4 py-1.5 text-xs text-muted-foreground backdrop-blur-sm">
                        Sign in to save history and unlock higher limits
                    </div>
                </div>
            )}

            {/* Input pinned to bottom */}
            {!welcome && (
                <ChatInput
                        files={files}
                        handleKeyDown={handleKeyDown}
                        isAuthenticated={isAuthenticated}
                        is_processing={isLoading}
                        layout="floating"
                        mode={mode}
                        onSend={handleSubmit}
                        onClearPowerPointDesigns={() => setPowerPointDesigns([])}
                        onTogglePowerPointDesign={togglePowerPointDesign}
                        powerPointDesigns={powerPointDesigns}
                        ref={inputRef}
                        setFiles={setFiles}
                        setMode={(nextMode) => setMode(nextMode as 'text' | 'image')}
                    />
            )}

            <Dialog open={showFocusSetup} onOpenChange={setShowFocusSetup}>
                <DialogContent className="max-h-[calc(100vh-2rem)] max-w-3xl overflow-hidden rounded-[28px] border-border/60 p-0">
                    <div className="flex max-h-[calc(100vh-2rem)] flex-col bg-background">
                        <DialogHeader>
                            <DialogTitle className="px-6 pt-6 sm:px-7 sm:pt-7">Choose workspace focus</DialogTitle>
                            <DialogDescription>
                                <span className="block px-6 sm:px-7">
                                    Select what this dashboard should optimize for. The AI will use this focus for new prompts after you apply it.
                                </span>
                            </DialogDescription>
                        </DialogHeader>

                        <div className="mt-6 flex-1 overflow-y-auto px-6 pb-2 sm:px-7">
                            <div className="grid gap-3 md:grid-cols-2">
                            {FOCUS_OPTIONS.map(({ value, label, description, icon: Icon }) => {
                                const isSelected = draftFocus === value;
                                const isApplied = appliedFocus === value;

                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        onClick={() => setDraftFocus(value)}
                                        className={`rounded-[20px] border px-4 py-4 text-left transition-all ${
                                            isSelected
                                                ? 'border-[#6f4cff]/55 bg-[#6f4cff]/10 shadow-[0_0_0_1px_rgba(111,76,255,0.16)]'
                                                : 'border-border/60 bg-background hover:border-[#6f4cff]/30 hover:bg-accent/35'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#6f4cff]/12 text-[#7c5cff]">
                                                <Icon className="h-4 w-4" />
                                            </div>
                                            {isApplied ? (
                                                <span className="rounded-full bg-[#6f4cff]/12 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#7c5cff]">
                                                    Active
                                                </span>
                                            ) : null}
                                        </div>
                                        <p className="mt-4 text-sm font-semibold text-foreground">{label}</p>
                                        <p className="mt-1 max-w-[24rem] text-[12px] leading-5 text-muted-foreground">{description}</p>
                                    </button>
                                );
                            })}
                            </div>
                        </div>

                        <DialogFooter className="mt-4 border-t border-border/50 px-6 py-5 sm:px-7">
                            <Button type="button" variant="outline" className="rounded-full" onClick={() => setShowFocusSetup(false)}>
                                Cancel
                            </Button>
                            <Button type="button" onClick={handleApplyFocus} className="rounded-full px-5">
                                Apply focus
                            </Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
