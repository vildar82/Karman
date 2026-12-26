#Requires -Version 7.4
param([switch]$SelfTest)

$ErrorActionPreference = 'Stop'
$managerId = 9116516595L

function Format-TelegramFailure([int]$Status, $Data) {
    $code = 'unknown'
    if (($Data.error_code -is [long] -or $Data.error_code -is [int]) -and
        $Data.error_code -ge 100 -and $Data.error_code -lt 600) {
        $code = $Data.error_code
    }
    # Emit only constants. Never include a server message, request URL or exception.
    $reason = 'unclassified'
    if ($Data.description -is [string]) {
        $description = $Data.description -creplace '^(Bad Request|Forbidden): ', ''
        $reason = switch -CaseSensitive -Exact ($description) {
            'USER_BOT_TO_BOT_DISABLED' { 'USER_BOT_TO_BOT_DISABLED' }
            'CHAT_WRITE_FORBIDDEN' { 'CHAT_WRITE_FORBIDDEN' }
            'PEER_ID_INVALID' { 'PEER_ID_INVALID' }
            'chat not found' { 'CHAT_NOT_FOUND' }
            'bots cannot send messages to bots' { 'BOT_MESSAGING_FORBIDDEN' }
            'bot was blocked by the user' { 'BOT_BLOCKED' }
            'Unauthorized' { 'UNAUTHORIZED' }
            default { 'unclassified' }
        }
    }
    return "HTTP=$Status error_code=$code reason=$reason"
}

function Invoke-StartProbe([long]$ChildId, [scriptblock]$Call) {
    if ($ChildId -le 0 -or $ChildId -eq $managerId) { throw 'Invalid child' }
    $me = & $Call getMe @{}
    if ($me.is_bot -ne $true -or $me.id -ne $ChildId) { throw 'Wrong bot' }
    $hook = & $Call getWebhookInfo @{}
    if ($hook.url -cne '' -or $hook.pending_update_count -ne 0) { throw 'Busy bot' }
    if (@(& $Call getUpdates @{ limit = 1; timeout = 0 }).Count) { throw 'Queue not empty' }
    $sent = & $Call sendMessage @{ chat_id = '@karman_notes_bot'; text = '/start' }
    if ($sent.chat.id -ne $managerId -or $sent.chat.type -ne 'private') { throw 'Wrong target' }
    foreach ($update in (& $Call getUpdates @{ limit = 5; timeout = 10 })) {
        $msg = $update.message
        if ($msg.from.id -eq $managerId -and $msg.from.is_bot -eq $true -and
            $msg.chat.id -eq $managerId -and $msg.chat.type -eq 'private' -and
            $msg.date -ge $sent.date -and $msg.reply_markup.inline_keyboard -and
            $msg.reply_markup.inline_keyboard[0][0].url -ceq 'https://t.me/karman_notes_bot?startapp') {
            return $true
        }
    }
    return $false
}

if ($SelfTest) {
    $cases = @{
        'Bad Request: USER_BOT_TO_BOT_DISABLED' = 'USER_BOT_TO_BOT_DISABLED'
        'Bad Request: chat not found' = 'CHAT_NOT_FOUND'
        'Forbidden: CHAT_WRITE_FORBIDDEN' = 'CHAT_WRITE_FORBIDDEN'
        'PEER_ID_INVALID' = 'PEER_ID_INVALID'
        'Bad Request: USER_BOT_TO_BOT_DISABLED https://example.invalid/secret' = 'unclassified'
        'Bad Request: 123456:fake @private' = 'unclassified'
        'UNKNOWN_LONG_SYMBOLIC_ERROR_CODE' = 'unclassified'
    }
    foreach ($case in $cases.GetEnumerator()) {
        $data = @{ error_code = 400; description = $case.Key }
        if ((Format-TelegramFailure 400 $data) -cne "HTTP=400 error_code=400 reason=$($case.Value)") {
            throw 'Failure classification mismatch'
        }
    }
    $invalid = @{ error_code = 'private'; description = @('chat not found', 'private') }
    if ((Format-TelegramFailure 502 $invalid) -cne 'HTTP=502 error_code=unknown reason=unclassified') {
        throw 'Unsafe malformed error'
    }
    foreach ($scenario in 'ok', 'wrongSender', 'webhook', 'queue', 'wrongChild', 'timeout') {
        $calls = [Collections.Generic.List[string]]::new()
        $mock = {
            param($method, $body)
            $calls.Add($method)
            $chat = @{ id = $managerId; type = 'private' }
            switch ($method) {
                getMe { @{ id = ($scenario -eq 'wrongChild' ? 55 : 44); is_bot = $true } }
                getWebhookInfo { @{ url = ($scenario -eq 'webhook' ? 'busy' : ''); pending_update_count = 0 } }
                sendMessage {
                    $request = $body | ConvertTo-Json -Compress | ConvertFrom-Json -AsHashtable
                    if ($request.Count -ne 2 -or $request.chat_id -cne '@karman_notes_bot' -or
                        $request.text -cne '/start') { throw 'Unexpected payload' }
                    @{ chat = $chat; date = 1 }
                }
                getUpdates {
                    if ($body.ContainsKey('offset')) { throw 'Unexpected offset' }
                    if (!$body.timeout) {
                        if ($scenario -eq 'queue') { @{ update_id = 1 } }
                    } elseif ($scenario -ne 'timeout') {
                        $button = @{ url = 'https://t.me/karman_notes_bot?startapp' }
                        @{ message = @{
                            from = @{ id = ($scenario -eq 'wrongSender' ? 99 : $managerId); is_bot = $true }
                            chat = $chat; date = 2; reply_markup = @{ inline_keyboard = ,@($button) }
                        } }
                    }
                }
            }
        }
        $blocked = $scenario -in 'webhook', 'queue', 'wrongChild'
        try { $ok = Invoke-StartProbe 44 $mock }
        catch { if (!$blocked) { throw }; $ok = $false }
        if ($ok -ne ($scenario -eq 'ok') -or @($calls -eq 'sendMessage').Count -ne [int](!$blocked)) {
            throw "Failed: $scenario"
        }
    }
    'Offline probe and diagnostic checks passed.'
    exit 0
}

if ([Console]::IsInputRedirected) { throw 'Interactive terminal required' }
try {
    $child = [long](Read-Host 'Approved managed bot ID')
    $secret = Read-Host 'Managed bot token only' -AsSecureString
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $deadline = [Threading.CancellationTokenSource]::new(25000)
    $ok = Invoke-StartProbe $child {
        param($method, $body)
        $token = [Net.NetworkCredential]::new('', $secret).Password
        if ($token -cnotmatch "^$([long]$child):[A-Za-z0-9_-]+$") { throw 'Invalid token' }
        $content = [Net.Http.StringContent]::new(($body | ConvertTo-Json -Compress), [Text.Encoding]::UTF8,
            'application/json')
        $uri = "https://api.telegram.org/bot$token/$method"
        $response = $client.PostAsync($uri, $content, $deadline.Token).GetAwaiter().GetResult()
        try { $data = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json }
        catch { $data = $null }
        if (!$response.IsSuccessStatusCode -or $data.ok -ne $true) {
            Write-Host (Format-TelegramFailure ([int]$response.StatusCode) $data)
            throw 'API error'
        }
        $data.result
    }
    if (!$ok) { throw 'No matching response' }
    'Verified Karman start response.'
} catch {
    'Probe stopped or no verified response. Do not retry automatically.'
    exit 1
} finally {
    if ($secret) { $secret.Dispose() }
    if ($client) { $client.Dispose() }
    if ($deadline) { $deadline.Dispose() }
}
