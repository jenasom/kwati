# Chat Title Sidebar Investigation

## 1. Executive Summary

The chat title is generated on the backend after the first assistant response completes, not at the exact moment the user presses send. The default frontend transport is SSE because `resources/js/spa/lib/chat-transport.ts` returns `sse` unless `VITE_CHAT_TRANSPORT=ws`.

In the default SSE path, the sidebar updates because `SpaChatInterface` receives `message.completed`, refetches the current conversation, and invalidates React Query key `['spa', 'conversations']`. The sidebar uses that same query key, so it rerenders with the newly persisted `conversations.title`.

In websocket mode, a queued job broadcasts `conversation.updated` to the user channel after the assistant completes. The sidebar subscribes to `user.{id}` and calls `conversations.refetch()`.

## 2. End-To-End Flow Diagram

```text
User clicks Send / presses Enter
-> SpaChatInput.handleFormSubmit()
-> SpaChatInterface.handleSubmit()
-> SpaChatInterface.sendMessage()
-> POST /api/chat/messages/stream
-> MessageController::storeStream()
-> ChatMessageService::sendStreaming()
-> ChatMessageService::queueSend()
-> Conversation created with "New chat" if needed
-> User message inserted
-> Assistant placeholder inserted
-> Grok streaming response starts
-> message.delta SSE events update assistant text
-> message.completed event
-> ChatMessageService::maybeAutoGenerateConversationTitle()
-> GrokApiService::generateTitle()
-> ChatTransportService::generateTitle()
-> conversations.title updated
-> SSE emits message.completed
-> SpaChatInterface invalidates ['spa','conversations']
-> SpaSidebar useQuery refetches /api/chat/conversations
-> sidebar rerenders with conversation.title
```

## 3. Relevant Files Inventory

### `resources/js/spa/components/SpaChatInput.tsx`

Purpose: input UI.

Functions and evidence:

- `handleFormSubmit()` calls `onSend(e, mode, files.length > 0 ? files : undefined)`.
- The `<form>` uses `onSubmit={handleFormSubmit}`.
- The textarea uses `onKeyDown={handleKeyDown}`.
- The send button is `type="submit"`.

How it connects:

- Receives `onSend` from `SpaChatInterface`.
- Calls back into `SpaChatInterface.handleSubmit()`.

Relevant snippet:

```tsx
const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault()
    onSend(e, mode, files.length > 0 ? files : undefined)
    clearFiles()
    if (inputRef.current) inputRef.current.style.height = "auto"
}

<form onSubmit={handleFormSubmit} className="relative">
```

### `resources/js/spa/components/SpaChatInterface.tsx`

Purpose: chat orchestration and local message state.

Functions involved:

- `handleSubmit()`
- `sendMessage()`
- `readEventStream()`
- `handleStreamEvent()`
- `syncConversation()`
- reducer actions such as `user.append`, `assistant.create`, `assistant.delta`, `assistant.complete`

How it connects:

- Renders `SpaChatInput`.
- Sends requests to `/api/chat/messages/stream` in SSE mode.
- Invalidates `['spa', 'conversations']`, which drives the sidebar list.
- In websocket mode, subscribes to `conversation.{conversationId}`.

Relevant snippets:

```tsx
const handleSubmit = useCallback(async (event: FormEvent, type: 'text' | 'image', attachedFiles?: File[]) => {
    event.preventDefault();
    const rawPrompt = inputRef.current?.value?.trim() ?? '';
    ...
    await sendMessage(prompt, type, attachedFiles);
}, [isLoading, navigate, sendMessage, state.conversationId]);
```

```tsx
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
```

```tsx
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
}
```

### `resources/js/spa/routes/layouts.tsx`

Purpose: app layout and left sidebar.

Functions/components involved:

- `SpaSidebar()`
- `groupConversations()`
- `AppLayout()`

How it connects:

- Uses React Query to fetch `/api/chat/conversations`.
- Renders `conversation.title`.
- Subscribes to `user.{userId}` for websocket updates.

Relevant snippets:

```tsx
const conversations = useQuery({
    queryKey: ['spa', 'conversations'],
    queryFn: () => apiRequest<{ conversations: Conversation[] }>('/api/chat/conversations'),
});
```

```tsx
useEffect(() => {
    if (!userId) return;

    return subscribeToPrivateChannel(`user.${userId}`, (eventName) => {
        if (eventName === 'conversation.updated') {
            void conversations.refetch();
        }
    });
}, [conversations, userId]);
```

```tsx
<NavLink className="min-w-0 flex-1 truncate px-1 py-1.5 leading-snug" to={`/c/${conversation.id}`}>
    {conversation.title || 'Untitled'}
</NavLink>
```

### `resources/js/spa/routes/app/chat-home.tsx`

Purpose: new chat route.

How it connects:

- Renders `SpaChatInterface` with `initialConversationId={null}` and `initialMessages={[]}`.

Relevant snippet:

```tsx
<SpaChatInterface
    initialConversationId={null}
    initialMessages={[]}
    isAuthenticated={true}
    userName={session.data?.user?.name?.split(' ')[0]}
/>
```

### `resources/js/spa/routes/app/conversation.tsx`

Purpose: existing conversation route.

How it connects:

- Loads `/api/chat/conversations/{conversationId}`.
- Passes mapped messages and the route conversation id into `SpaChatInterface`.
- Subscribes to user-level conversation events for delete/refetch cases.

Relevant snippet:

```tsx
const conversation = useQuery({
    queryKey: ['spa', 'conversation', conversationId],
    queryFn: () => apiRequest<ConversationResponse>(`/api/chat/conversations/${conversationId}`),
});
```

```tsx
<SpaChatInterface
    initialConversationId={conversationId}
    initialMessages={messages}
    isAuthenticated={true}
    userName={session.data?.user?.name?.split(' ')[0]}
/>
```

### `resources/js/spa/lib/chat-transport.ts`

Purpose: chooses SSE or websocket chat transport.

Relevant snippet:

```ts
export type ChatTransport = 'sse' | 'ws';

export function getChatTransport(): ChatTransport {
    const configured = String(import.meta.env.VITE_CHAT_TRANSPORT ?? 'sse').toLowerCase();

    return configured === 'ws' ? 'ws' : 'sse';
}
```

Conclusion:

- Default transport is SSE.
- Websocket path is used only when `VITE_CHAT_TRANSPORT=ws`.

### `resources/js/spa/lib/realtime.ts`

Purpose: Laravel Echo/Reverb private-channel subscription helper.

How it connects:

- Used by `SpaSidebar` for `user.{id}`.
- Used by `SpaChatInterface` for `conversation.{conversationId}` in websocket mode.

Relevant snippet:

```ts
channel.listen('.realtime.event', (payload: RealtimePayload) => {
    if (!payload?.event) {
        return;
    }

    onEvent(payload.event, payload);
});
```

### `routes/api.php`

Purpose: registers chat endpoints.

Relevant endpoints:

```php
Route::get('/conversations', [ChatConversationController::class, 'index']);
Route::get('/conversations/{conversation}', [ChatConversationController::class, 'show']);
Route::patch('/conversations/{conversation}', [ChatConversationController::class, 'update']);
Route::post('/messages', [ChatMessageController::class, 'store']);
Route::post('/messages/stream', [ChatMessageController::class, 'storeStream']);
Route::post('/messages/{message}/regenerate', [ChatMessageController::class, 'regenerate']);
Route::post('/messages/{message}/regenerate/stream', [ChatMessageController::class, 'regenerateStream']);
```

### `app/Http/Controllers/Api/Chat/MessageController.php`

Purpose: message API controller.

Functions involved:

- `store()`: websocket/queue mode
- `storeStream()`: SSE mode
- `regenerate()`
- `regenerateStream()`
- `ensureMessageOrFiles()`
- `withDefaultAttachmentPrompt()`

How it connects:

- `storeStream()` calls `ChatMessageService::sendStreaming()`.
- `store()` calls `ChatMessageService::queueSend()`, broadcasts initial events, and dispatches `ProcessChatMessageRealtime`.

Relevant SSE snippet:

```php
public function storeStream(Request $request): StreamedResponse
{
    $validated = $request->validate([
        'conversation_id' => ['nullable', 'string', 'exists:conversations,id'],
        'message' => ['nullable', 'string'],
        'type' => ['nullable', 'string'],
        'model' => ['nullable', 'string'],
        'files' => ['nullable', 'array'],
    ]);

    return response()->stream(function () use ($request, $validated): void {
        ...
        $this->messages->sendStreaming($request->user(), $validated, $emit);
    }, 200, [
        'Content-Type' => 'text/event-stream',
    ]);
}
```

Relevant websocket/queue snippet:

```php
$prepared = $this->messages->queueSend($request->user(), $validated);
...
$this->publisher->conversationUpdated($prepared['conversation'], $prepared['user_message']->content_text);
ProcessChatMessageRealtime::dispatch($assistantMessage->id);
```

### `app/Http/Controllers/Api/Chat/ConversationController.php`

Purpose: conversation list/show/update/delete endpoints.

Functions involved:

- `index()`
- `show()`
- `update()`
- `destroy()`
- `destroyAll()`

How it connects:

- Sidebar calls `index()`.
- `update()` broadcasts `conversation.updated` after manual title edits.

Relevant snippet:

```php
public function index(Request $request): JsonResponse
{
    return response()->json([
        'success' => true,
        'conversations' => $this->conversations->listForUser($request->user()),
    ]);
}
```

### `app/Services/Chat/ChatConversationService.php`

Purpose: conversation CRUD and serialization.

Functions involved:

- `listForUser()`
- `create()`
- `show()`
- `update()`
- `isDefaultTitle()`

How it connects:

- `create()` gives new conversations the title `New chat`.
- `listForUser()` returns the title consumed by the sidebar.
- `update()` marks manual titles as non-AI-generated.

Relevant snippets:

```php
public const DEFAULT_TITLE = 'New chat';
```

```php
public function create(User $user, ?string $title = null): Conversation
{
    return Conversation::create([
        'user_id' => $user->id,
        'title' => $title ?: self::DEFAULT_TITLE,
        'context' => [],
    ]);
}
```

```php
return [
    'id' => $conversation->id,
    'title' => $conversation->title ?: self::DEFAULT_TITLE,
    'ai_generated_title' => $conversation->ai_generated_title,
    'title_generated_at' => $conversation->title_generated_at?->toIso8601String(),
    'updated_at' => $conversation->updated_at?->toIso8601String(),
    'messages_count' => ChatMessage::where('conversation_id', $conversation->id)->count(),
    'last_message' => $lastMessage?->content_text,
];
```

```php
if (array_key_exists('title', $attributes)) {
    $attributes['ai_generated_title'] = false;
}
```

### `app/Services/Chat/ChatMessageService.php`

Purpose: core message lifecycle and automatic title generation.

Functions involved:

- `queueSend()`
- `sendStreaming()`
- `processAssistantMessage()`
- `maybeAutoGenerateConversationTitle()`
- `shouldAutoGenerateConversationTitle()`
- `buildConversationTitlePrompt()`
- `resolveConversation()`
- `createUserMessage()`

How it connects:

- Creates conversations/messages.
- Streams assistant response.
- Generates and persists title after the first assistant response completes.

Relevant snippets:

```php
public function queueSend(User $user, array $payload): array
{
    $conversation = $this->resolveConversation($user, $payload['conversation_id'] ?? null, $payload['message'] ?? null);
    $userMessage = $this->createUserMessage($conversation, $payload);
    $assistantMessage = ChatMessage::create([
        'conversation_id' => $conversation->id,
        'reply_to_id' => $userMessage->id,
        'role' => 'assistant',
        'status' => 'streaming',
        'provider' => 'grok',
        'model' => $payload['model'] ?? 'grok-4-fast-non-reasoning',
        'content_markdown' => '',
        'content_text' => '',
    ]);
}
```

```php
if ($eventName === 'message.completed') {
    $assistantMessage->updateQuietly([
        'status' => 'completed',
        'content_markdown' => $finalMarkdown,
        'content_text' => $this->composer->toPlainText($finalMarkdown),
    ]);

    $this->maybeAutoGenerateConversationTitle(
        $conversation->fresh(),
        $assistantMessage->fresh(['replyTo'])
    );
}
```

### `app/Contracts/ChatProvider.php`

Purpose: provider contract.

Relevant method:

```php
public function generateTitle(string $prompt): string;
```

### `app/Services/Chat/GrokChatProvider.php`

Purpose: Grok provider adapter.

Relevant snippet:

```php
public function generateTitle(string $prompt): string
{
    return $this->grok->generateTitle($prompt);
}
```

### `app/Services/GrokApiService.php`

Purpose: xAI/Grok service wrapper.

Relevant snippets:

```php
private string $apiEndpoint = 'https://api.x.ai/v1/chat/completions';
```

```php
public function generateTitle(string $prompt, string $model = 'grok-4'): string
{
    return $this->chatTransportService->generateTitle(
        client: $this->client,
        apiEndpoint: $this->apiEndpoint,
        apiKey: $this->getCurrentApiKey(),
        supportedModels: self::GROK_MODELS,
        prompt: $prompt,
        model: $model,
    );
}
```

### `app/Services/Grok/ChatTransportService.php`

Purpose: performs Grok HTTP requests.

Relevant title-generation snippet:

```php
public function generateTitle(..., string $prompt, string $model = 'grok-4'): string
{
    $payload = [
        'model' => $model,
        'messages' => [
            ['role' => 'system', 'content' => 'You are Grok, generate a short, descriptive title (2-6 words) for this message.'],
            ['role' => 'user', 'content' => $prompt],
        ],
        'stream' => false,
        'temperature' => 0.7,
    ];
}
```

### `app/Jobs/ProcessChatMessageRealtime.php`

Purpose: websocket/queue processing path.

Functions involved:

- `handle()`
- `failed()`

How it connects:

- Implements `ShouldQueue`.
- Calls `ChatMessageService::processAssistantMessage()`.
- Broadcasts `conversation.updated` after `message.completed` or `message.failed`.

Relevant snippet:

```php
class ProcessChatMessageRealtime implements ShouldQueue
```

```php
$messages->processAssistantMessage($assistantMessage, function (string $eventName, array $payload) use (...) {
    $publisher->toConversation($conversation->id, array_merge($payload, [
        'event' => $eventName,
        'conversation_id' => $conversation->id,
    ]));

    if (in_array($eventName, ['message.completed', 'message.failed'], true)) {
        $publisher->conversationUpdated(
            $conversation->fresh(),
            $assistantMessage->fresh()?->content_text ?: $assistantMessage->fresh()?->content_markdown
        );
    }
});
```

### `app/Services/Realtime/RealtimePublisher.php`

Purpose: broadcast helper.

Functions involved:

- `toConversation()`
- `toUser()`
- `conversationUpdated()`

Relevant snippet:

```php
public function conversationUpdated(Conversation $conversation, ?string $lastMessage = null): void
{
    $this->toUser($conversation->user_id, [
        'event' => 'conversation.updated',
        'conversation' => [
            'id' => $conversation->id,
            'title' => $conversation->title ?: 'New chat',
            'ai_generated_title' => $conversation->ai_generated_title,
            'title_generated_at' => $conversation->title_generated_at?->toIso8601String(),
            'updated_at' => $conversation->updated_at?->toIso8601String(),
            'last_message' => $lastMessage,
        ],
    ]);
}
```

### `app/Models/Conversation.php`

Purpose: Eloquent model for conversations.

Relevant fields:

```php
protected $fillable = [
    'user_id',
    'title',
    'context',
    'description',
    'canvas_mode',
    'ai_generated_title',
    'title_generated_at',
    'type',
    'mode',
    'language',
    'voice_settings',
];
```

Relevant casts:

```php
protected $casts = [
    'context' => 'array',
    'canvas_mode' => 'boolean',
    'ai_generated_title' => 'boolean',
    'title_generated_at' => 'datetime',
];
```

### `app/Models/ChatMessage.php`

Purpose: Eloquent model for normalized chat messages.

Relevant fields:

```php
protected $fillable = [
    'conversation_id',
    'legacy_chat_id',
    'reply_to_id',
    'role',
    'status',
    'provider',
    'model',
    'type',
    'content_markdown',
    'content_text',
    'thinking',
    'error_message',
];
```

Relevant relationships:

```php
public function conversation(): BelongsTo
public function attachments(): HasMany
public function toolRuns(): HasMany
public function sources(): HasMany
public function replyTo(): BelongsTo
```

## 4. Title Generation Analysis

Title generation lives in `ChatMessageService::maybeAutoGenerateConversationTitle()`.

Important behavior:

- It only runs if the title is the default title or the current title is AI-generated.
- It only runs when the conversation has exactly one assistant message.
- It uses a separate non-streaming LLM call.
- It uses both the first user prompt and the first assistant reply.
- It stores the title in `conversations.title`.
- It marks `ai_generated_title=true`.
- It stores `title_generated_at=now()`.
- It truncates the result to 255 characters.
- It catches failures and logs a warning without failing the chat response.

Relevant snippet:

```php
private function maybeAutoGenerateConversationTitle(Conversation $conversation, ChatMessage $assistantMessage): void
{
    if (! $this->shouldAutoGenerateConversationTitle($conversation)) {
        return;
    }

    $assistantCount = ChatMessage::query()
        ->where('conversation_id', $conversation->id)
        ->where('role', 'assistant')
        ->count();

    if ($assistantCount !== 1) {
        return;
    }

    try {
        $title = trim($this->provider->generateTitle($this->buildConversationTitlePrompt($assistantMessage)));

        if ($title === '') {
            return;
        }

        $conversation->update([
            'title' => Str::limit($title, 255, ''),
            'ai_generated_title' => true,
            'title_generated_at' => now(),
        ]);
    } catch (\Throwable $throwable) {
        Log::warning('Conversation title generation failed', [
            'conversation_id' => $conversation->id,
            'message_id' => $assistantMessage->id,
            'error' => $throwable->getMessage(),
        ]);
    }
}
```

Eligibility logic:

```php
private function shouldAutoGenerateConversationTitle(Conversation $conversation): bool
{
    return ChatConversationService::isDefaultTitle($conversation->title) || (bool) $conversation->ai_generated_title;
}
```

Prompt construction:

```php
private function buildConversationTitlePrompt(ChatMessage $assistantMessage): string
{
    $userPrompt = trim((string) ($assistantMessage->replyTo?->content_text ?? $assistantMessage->replyTo?->content_markdown ?? ''));
    $assistantReply = trim((string) ($assistantMessage->content_text ?? $assistantMessage->content_markdown ?? ''));

    return trim("User: {$userPrompt}\nAssistant: {$assistantReply}");
}
```

Dedicated title-generation prompt and parameters:

```php
$payload = [
    'model' => $model,
    'messages' => [
        ['role' => 'system', 'content' => 'You are Grok, generate a short, descriptive title (2-6 words) for this message.'],
        ['role' => 'user', 'content' => $prompt],
    ],
    'stream' => false,
    'temperature' => 0.7,
];
```

Model:

- Default title model is `grok-4`, from `GrokApiService::generateTitle(string $prompt, string $model = 'grok-4')`.

Expected response format:

- Plain text title.
- The code trims whitespace and quotes:

```php
$title = $result['choices'][0]['message']['content'] ?? '';
$title = trim($title, " \t\n\r\0\x0B\"'");
```

Caching/regeneration:

- There is no separate title cache.
- The persisted database value is the cache.
- Automatic generation can run only under the first-assistant-message guard.
- Manual title update sets `ai_generated_title=false`, which prevents automatic overwrite.
- No dedicated "regenerate title" endpoint was found in this flow.

## 5. State Management Analysis

Frontend message state is local React reducer state in `SpaChatInterface`.

State shape:

```ts
type ChatState = {
    messages: Message[];
    conversationId: string | null;
    streamingMessageId: string | null;
};
```

Reducer actions:

```ts
| { type: 'hydrate'; conversationId: string | null; messages: Message[] }
| { type: 'user.append'; message: Message }
| { type: 'assistant.create'; message: Message; conversationId?: string | null; replace?: boolean }
| { type: 'assistant.delta'; messageId: string; content: string }
| { type: 'attachment.add'; messageId: string; attachment: ChatAttachment }
| { type: 'tool.sync'; messageId: string; toolRun: ChatToolRun }
| { type: 'assistant.complete'; messageId: string; content?: string; attachments?: ChatAttachment[] }
| { type: 'assistant.fail'; messageId: string; error: string };
```

Sidebar/server state uses TanStack React Query.

Sidebar query:

```ts
const conversations = useQuery({
    queryKey: ['spa', 'conversations'],
    queryFn: () => apiRequest<{ conversations: Conversation[] }>('/api/chat/conversations'),
});
```

Chat screen invalidation:

```ts
void queryClient.invalidateQueries({ queryKey: ['spa', 'conversations'] });
```

No Redux, Zustand, MobX, or Signals were found in this path.

Propagation:

1. Backend updates `conversations.title`.
2. Frontend invalidates or refetches `['spa', 'conversations']`.
3. React Query updates `conversations.data`.
4. `SpaSidebar()` rerenders.
5. Sidebar displays `conversation.title`.

## 6. Database Analysis

### `conversations`

Model: `app/Models/Conversation.php`

Relevant fields:

- `id`
- `user_id`
- `title`
- `context`
- `description`
- `canvas_mode`
- `ai_generated_title`
- `title_generated_at`
- `type`
- `mode`
- `language`
- `voice_settings`
- timestamps

Relationships:

- `belongsTo(User::class)`
- `hasMany(Chat::class)`
- `hasMany(VoiceConversation::class, 'conversation_id')`
- `hasMany(ConversationShare::class)`

Migrations:

- `database/migrations/2025_05_26_230300_create_chats_table.php` creates `conversations`.
- `database/migrations/2025_11_09_192932_add_ai_generated_title_to_conversations_table.php` adds `ai_generated_title` and `title_generated_at`.
- `database/migrations/2026_04_04_000003_normalize_chat_tables.php` also ensures these normalized columns exist.

Indexes/foreign keys found:

- `user_id` foreign key references `users.id` with cascade delete.
- Index on `user_id`.
- Index on `title`.
- Index on `context`.

### `chat_messages`

Model: `app/Models/ChatMessage.php`

Relevant fields:

- `id`
- `conversation_id`
- `legacy_chat_id`
- `reply_to_id`
- `role`
- `status`
- `provider`
- `model`
- `type`
- `content_markdown`
- `content_text`
- `thinking`
- `error_message`
- timestamps

Relationships:

- `belongsTo(Conversation::class)`
- `hasMany(ChatMessageAttachment::class)`
- `hasMany(ChatToolRun::class)`
- `hasMany(ChatMessageSource::class)`
- `belongsTo(self::class, 'reply_to_id')`

Migration:

- `database/migrations/2026_04_05_000001_create_chat_runtime_tables.php`

Foreign keys:

- `conversation_id` references `conversations.id` with cascade delete.

Indexes:

- `legacy_chat_id` indexed.
- Other runtime tables index `chat_message_id`.

### `chat_message_attachments`

Purpose: stores uploaded/generated attachments for messages.

Migration:

- `database/migrations/2026_04_05_000001_create_chat_runtime_tables.php`

Relevant fields from migration evidence:

- `id`
- `chat_message_id`
- `legacy_chat_file_id`
- `kind`
- `name`
- `mime_type`
- `size`
- `url`
- `path`
- `payload`
- timestamps

Foreign key:

- `chat_message_id` references `chat_messages.id` with cascade delete.

### `chat_tool_runs`

Purpose: stores tool execution status/result for assistant messages.

Migration:

- `database/migrations/2026_04_05_000001_create_chat_runtime_tables.php`

Relevant fields:

- `id`
- `chat_message_id`
- `tool_name`
- `status`
- `summary`
- `arguments`
- `result`
- `error_message`
- timestamps

Foreign key:

- `chat_message_id` references `chat_messages.id` with cascade delete.

### `chat_message_sources`

Purpose: stores references/sources produced by tool runs.

Migration:

- `database/migrations/2026_04_05_000001_create_chat_runtime_tables.php`

Relevant fields:

- `id`
- `chat_message_id`
- `chat_tool_run_id`
- `position`
- `title`
- `url`
- `snippet`
- `payload`
- timestamps

Foreign keys:

- `chat_message_id` references `chat_messages.id` with cascade delete.
- `chat_tool_run_id` references `chat_tool_runs.id` with null-on-delete.

## 7. Real-Time Update Analysis

### Default SSE path

Default path is SSE because `getChatTransport()` returns `sse` unless configured otherwise.

Sequence:

1. `SpaChatInterface.sendMessage()` posts to `/api/chat/messages/stream`.
2. `MessageController::storeStream()` returns an SSE stream.
3. `ChatMessageService::sendStreaming()` emits `message.created`, `message.delta`, and `message.completed`.
4. Before the `message.completed` event reaches the frontend, `processAssistantMessage()` has already called `maybeAutoGenerateConversationTitle()`.
5. The database title is updated.
6. Frontend receives `message.completed`.
7. `SpaChatInterface.handleStreamEvent()` invalidates `['spa', 'conversations']`.
8. `SpaSidebar()` refetches `/api/chat/conversations`.
9. Sidebar rerenders with the new title.

Relevant frontend proof:

```tsx
if (eventName === 'message.completed' && messageId) {
    ...
    if (conversationId) {
        await syncConversation(conversationId);
        void queryClient.invalidateQueries({ queryKey: ['spa', 'conversations'] });
    }
}
```

### Websocket/queue path

Sequence:

1. `SpaChatInterface.sendMessage()` posts to `/api/chat/messages` when `chatTransport === 'ws'`.
2. `MessageController::store()` calls `queueSend()`.
3. `MessageController::store()` dispatches `ProcessChatMessageRealtime`.
4. Job runs `ChatMessageService::processAssistantMessage()`.
5. On `message.completed`, title is generated and saved.
6. Job broadcasts `conversation.updated` to user private channel.
7. `SpaSidebar()` receives `conversation.updated`.
8. `SpaSidebar()` calls `conversations.refetch()`.

Relevant backend proof:

```php
if (in_array($eventName, ['message.completed', 'message.failed'], true)) {
    $publisher->conversationUpdated(
        $conversation->fresh(),
        $assistantMessage->fresh()?->content_text ?: $assistantMessage->fresh()?->content_markdown
    );
}
```

Relevant sidebar proof:

```tsx
return subscribeToPrivateChannel(`user.${userId}`, (eventName) => {
    if (eventName === 'conversation.updated') {
        void conversations.refetch();
    }
});
```

### Polling

No polling drives the chat sidebar title update. Polling was found in the analytics result route, but not in this chat-title sidebar path.

### Optimistic updates

The message list has optimistic local insertion of the user message via reducer action `user.append`.

The sidebar title is not optimistically changed to an AI title. It is refreshed from the backend after completion/title generation.

## 8. Dependency Graph

```text
SpaChatInput.handleFormSubmit
-> SpaChatInterface.handleSubmit
-> SpaChatInterface.sendMessage
-> POST /api/chat/messages/stream
-> routes/api.php -> MessageController::storeStream
-> ChatMessageService::sendStreaming
-> ChatMessageService::queueSend
-> ChatConversationService::create if no conversation_id
-> ChatMessage::create user message
-> ChatMessage::create assistant placeholder
-> ChatMessageService::processAssistantMessage
-> GrokChatProvider::streamResponse
-> GrokApiService::generateStreamingChat
-> ChatTransportService::generateStreamingChat
-> message.completed
-> ChatMessageService::maybeAutoGenerateConversationTitle
-> GrokChatProvider::generateTitle
-> GrokApiService::generateTitle
-> ChatTransportService::generateTitle
-> Conversation::update title
-> SSE message.completed returns to frontend
-> SpaChatInterface.handleStreamEvent
-> queryClient.invalidateQueries(['spa','conversations'])
-> SpaSidebar useQuery refetches /api/chat/conversations
-> ChatConversationService::listForUser
-> sidebar renders conversation.title
```

Websocket variant:

```text
SpaChatInterface.sendMessage
-> POST /api/chat/messages
-> MessageController::store
-> ChatMessageService::queueSend
-> ProcessChatMessageRealtime::dispatch
-> ProcessChatMessageRealtime::handle
-> ChatMessageService::processAssistantMessage
-> message.completed
-> ChatMessageService::maybeAutoGenerateConversationTitle
-> Conversation::update title
-> RealtimePublisher::conversationUpdated
-> broadcast user.{id} conversation.updated
-> SpaSidebar subscribeToPrivateChannel(user.{id})
-> conversations.refetch()
-> sidebar renders conversation.title
```

## 9. REBUILD GUIDE

### Architecture

Use a split architecture:

- Frontend chat input and message list use local component state for streaming UX.
- Sidebar uses server-state cache for conversation summaries.
- Backend owns conversation creation, message persistence, assistant generation, and title generation.
- Title generation is a post-assistant-completion step.

### Required Components

Frontend:

- Chat input component with submit handler.
- Chat interface component with:
  - local message reducer
  - `sendMessage()`
  - SSE or websocket event handling
  - conversations query invalidation
- Sidebar component with:
  - `useQuery(['conversations'])`
  - render list of conversation titles
  - optional websocket subscription to user-level conversation events

Backend:

- Message controller.
- Conversation controller.
- Conversation service.
- Message service.
- Chat provider abstraction.
- AI provider adapter.
- Realtime publisher.
- Optional queued job for websocket processing.

### Database Schema

Minimum schema:

```sql
conversations (
  id primary key,
  user_id foreign key,
  title varchar(255),
  ai_generated_title boolean default false,
  title_generated_at timestamp null,
  created_at timestamp,
  updated_at timestamp
)

chat_messages (
  id primary key,
  conversation_id foreign key,
  reply_to_id nullable foreign key,
  role varchar,
  status varchar,
  provider varchar null,
  model varchar null,
  type varchar,
  content_markdown text,
  content_text text,
  error_message text null,
  created_at timestamp,
  updated_at timestamp
)
```

Useful indexes:

- `conversations.user_id`
- `conversations.title`
- `chat_messages.conversation_id`
- `chat_messages.reply_to_id`

### Backend Endpoints

Required:

- `GET /api/chat/conversations`: returns conversation summaries with `id`, `title`, `ai_generated_title`, `title_generated_at`, `updated_at`, `last_message`.
- `GET /api/chat/conversations/{id}`: returns one conversation plus messages.
- `POST /api/chat/messages/stream`: SSE send endpoint.
- Optional `POST /api/chat/messages`: websocket/queue send endpoint.
- Optional `PATCH /api/chat/conversations/{id}`: manual title update.

### AI Title Generation Workflow

1. User sends first message.
2. Backend creates conversation with title `New chat`.
3. Backend creates user message.
4. Backend creates assistant placeholder.
5. Backend streams/generates assistant response.
6. On assistant completion:
   - Count assistant messages in conversation.
   - If count is not `1`, skip.
   - If title is not default and not AI-generated, skip.
   - Build title prompt:

```text
User: {first user prompt}
Assistant: {first assistant reply}
```

7. Call title model with system prompt:

```text
You are Grok, generate a short, descriptive title (2-6 words) for this message.
```

8. Use non-streaming completion, temperature `0.7`, model `grok-4` or equivalent.
9. Trim response.
10. Save `title`, `ai_generated_title=true`, `title_generated_at=now()`.
11. If the call fails, log and leave title unchanged.

### Real-Time Update Workflow

SSE approach:

1. Backend generates and saves title before emitting final `message.completed`.
2. Frontend receives `message.completed`.
3. Frontend invalidates/refetches `['conversations']`.
4. Sidebar rerenders.

Websocket approach:

1. Backend queued job generates and saves title.
2. Backend broadcasts `conversation.updated` to `user.{id}`.
3. Sidebar receives event.
4. Sidebar refetches conversation summaries.
5. Sidebar rerenders.

### Frontend State Management

Recommended:

- Local reducer for current chat messages.
- React Query or equivalent for conversation summaries.
- Query invalidation after assistant completion.
- Refetch on `conversation.updated` event.

Core sidebar pseudocode:

```tsx
const conversations = useQuery({
  queryKey: ['conversations'],
  queryFn: fetchConversations,
});

subscribeToPrivateChannel(`user.${userId}`, (eventName) => {
  if (eventName === 'conversation.updated') {
    conversations.refetch();
  }
});

return conversations.data.map(c => <Link>{c.title}</Link>);
```

Core chat completion pseudocode:

```tsx
if (eventName === 'message.completed') {
  completeAssistantMessage();
  await refetchCurrentConversation();
  queryClient.invalidateQueries({ queryKey: ['conversations'] });
}
```

## 10. Risks, Edge Cases, and Hidden Dependencies

- The title does not appear immediately at send time in the default SSE path; it appears after assistant completion and title generation finish.
- If title generation fails, the app logs a warning and keeps the old title.
- If `VITE_CHAT_TRANSPORT=ws`, queue workers must be running.
- If websocket mode is used, Laravel Reverb/Echo broadcasting must be configured.
- If default SSE mode is used, sidebar refresh relies on React Query invalidation, not websocket delivery.
- Manual title edits set `ai_generated_title=false`, preventing automatic overwrites.
- The title model is separate from the chat model. Chat defaults to `grok-4-fast-non-reasoning`, while title generation defaults to `grok-4`.
- The title is generated only when assistant count is exactly `1`; later messages do not trigger new title generation.
- New conversations initially appear as `New chat` until title generation completes and the sidebar query refreshes.
- The persisted database title is the cache; there is no separate title cache layer in this path.
- The route changes to `/c/{conversationId}` using `history.replaceState()` after the backend creates a conversation id for a new chat.

