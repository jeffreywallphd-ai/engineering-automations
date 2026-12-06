param(
    [int]$Port = 5080
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$webRoot = Join-Path $root 'wwwroot'
$dataPath = Join-Path $root 'data\records.json'
$records = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
$sessions = @{}
$failedLogins = @{}
$accounts = @{}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$Port/")

function New-RandomToken {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function New-PasswordRecord([string]$Password) {
    $salt = New-Object byte[] 16
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($salt)
    $rng.Dispose()
    $derive = [System.Security.Cryptography.Rfc2898DeriveBytes]::new($Password, $salt, 180000, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    $hash = $derive.GetBytes(32)
    $derive.Dispose()
    return @{ Salt = $salt; Hash = $hash }
}

function Test-Password([string]$Password, $Stored) {
    $derive = [System.Security.Cryptography.Rfc2898DeriveBytes]::new($Password, $Stored.Salt, 180000, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    $actual = $derive.GetBytes(32)
    $derive.Dispose()
    $difference = 0
    for ($i = 0; $i -lt $actual.Length; $i++) {
        $difference = $difference -bor ($actual[$i] -bxor $Stored.Hash[$i])
    }
    return $difference -eq 0
}

function Send-Response($Context, [int]$Status, [string]$ContentType, [byte[]]$Body) {
    $response = $Context.Response
    $response.StatusCode = $Status
    $response.ContentType = $ContentType
    $response.ContentEncoding = [System.Text.Encoding]::UTF8
    $response.Headers['Cache-Control'] = 'no-store'
    $response.Headers['X-Content-Type-Options'] = 'nosniff'
    $response.Headers['Referrer-Policy'] = 'no-referrer'
    $response.Headers['Content-Security-Policy'] = "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    $response.ContentLength64 = $Body.Length
    $response.OutputStream.Write($Body, 0, $Body.Length)
    $response.Close()
}

function Send-Json($Context, [int]$Status, $Value) {
    $json = ConvertTo-Json -InputObject $Value -Depth 20 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    Send-Response $Context $Status 'application/json; charset=utf-8' $bytes
}

function Get-RequestBody($Context) {
    $reader = New-Object System.IO.StreamReader($Context.Request.InputStream, $Context.Request.ContentEncoding)
    try {
        return $reader.ReadToEnd() | ConvertFrom-Json
    } finally {
        $reader.Dispose()
    }
}

function Get-Session($Context) {
    $cookie = $Context.Request.Cookies['p1_session']
    if ($null -eq $cookie) { return $null }
    $key = $cookie.Value
    if (-not $sessions.ContainsKey($key)) { return $null }
    $session = $sessions[$key]
    if ($session.Expires -lt [DateTime]::UtcNow) {
        $sessions.Remove($key)
        return $null
    }
    $session.Expires = [DateTime]::UtcNow.AddHours(8)
    return $session
}

function Get-VisibleRecords($Session) {
    $visible = New-Object System.Collections.ArrayList
    foreach ($candidate in $records) {
        foreach ($group in $candidate.accessGroups) {
            if (@($Session.Groups) -contains [string]$group) {
                [void]$visible.Add($candidate)
                break
            }
        }
    }
    return @($visible.ToArray())
}

function Get-MatchingRecords([string]$Query, $Session) {
    $visible = Get-VisibleRecords $Session
    if ([string]::IsNullOrWhiteSpace($Query)) { return @($visible | Select-Object -First 6) }
    $terms = @($Query.ToLowerInvariant() -split '\s+' | Where-Object { $_.Length -gt 0 })
    return @($visible | Where-Object {
        $record = $_
        $haystack = (@(
            $record.id, $record.product, $record.component, $record.partNumber,
            $record.failureDescription, $record.analysis, $record.testResults,
            @($record.documents | ForEach-Object { $_.title, $_.category, $_.description }) -join ' '
        ) -join ' ').ToLowerInvariant()
        foreach ($term in $terms) {
            if ($haystack.Contains($term)) { return $true }
        }
        return $false
    })
}

function New-RecordCard($Record) {
    return @{
        id = $Record.id
        product = $Record.product
        component = $Record.component
        partNumber = $Record.partNumber
        date = $Record.date
        failureDescription = $Record.failureDescription
        analysis = $Record.analysis
        testResults = $Record.testResults
        documents = @($Record.documents | ForEach-Object {
            @{ id = $_.id; title = $_.title; category = $_.category; description = $_.description }
        })
        label = 'SYNTHETIC'
    }
}

function New-SourceSummary($Matches) {
    $statements = @()
    foreach ($record in $Matches) {
        $failureDocument = $record.documents | Where-Object { $_.category -eq 'Failure analysis' } | Select-Object -First 1
        $testDocument = $record.documents | Where-Object { $_.category -eq 'Test report' } | Select-Object -First 1
        if ($null -ne $failureDocument) {
            $statements += @{
                text = "$($record.id) records: $($record.failureDescription)"
                sources = @(@{ id = $failureDocument.id; title = $failureDocument.title })
            }
        }
        if ($null -ne $testDocument) {
            $statements += @{
                text = "The archived test record states: $($record.testResults)"
                sources = @(@{ id = $testDocument.id; title = $testDocument.title })
            }
        }
    }
    return $statements
}

function Handle-Api($Context) {
    $request = $Context.Request
    $path = $request.Url.AbsolutePath
    $method = $request.HttpMethod

    if ($method -eq 'POST' -and $path -in @('/api/login', '/api/logout')) {
        $origin = $request.Headers['Origin']
        if ($origin -and $origin -ne "http://127.0.0.1:$Port") {
            Send-Json $Context 403 @{ error = 'Cross-origin requests are not allowed.' }
            return
        }
    }

    if ($method -eq 'POST' -and $path -eq '/api/login') {
        $ip = $request.RemoteEndPoint.Address.ToString()
        if ($failedLogins.ContainsKey($ip) -and $failedLogins[$ip].Until -gt [DateTime]::UtcNow -and $failedLogins[$ip].Count -ge 5) {
            Send-Json $Context 429 @{ error = 'Too many attempts. Try again in 15 minutes.' }
            return
        }
        $body = Get-RequestBody $Context
        $username = ([string]$body.username).Trim().ToLowerInvariant()
        $password = [string]$body.password
        if ($accounts.ContainsKey($username) -and (Test-Password $password $accounts[$username].Password)) {
            $failedLogins.Remove($ip)
            $token = New-RandomToken
            $account = $accounts[$username]
            $sessions[$token] = @{
                Username = $username
                Role = $account.Role
                Groups = $account.Groups
                History = [System.Collections.ArrayList]::new()
                Expires = [DateTime]::UtcNow.AddHours(8)
            }
            $Context.Response.Headers.Add('Set-Cookie', "p1_session=$token; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800")
            Send-Json $Context 200 @{ username = $username; role = $account.Role; groups = $account.Groups }
            return
        }
        if (-not $failedLogins.ContainsKey($ip) -or $failedLogins[$ip].Until -lt [DateTime]::UtcNow) {
            $failedLogins[$ip] = @{ Count = 0; Until = [DateTime]::UtcNow.AddMinutes(15) }
        }
        $failedLogins[$ip].Count++
        Send-Json $Context 401 @{ error = 'Invalid username or password.' }
        return
    }

    if ($method -eq 'POST' -and $path -eq '/api/logout') {
        $cookie = $request.Cookies['p1_session']
        if ($null -ne $cookie) { $sessions.Remove($cookie.Value) }
        $Context.Response.Headers.Add('Set-Cookie', 'p1_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
        Send-Json $Context 200 @{ ok = $true }
        return
    }

    $session = Get-Session $Context
    if ($method -eq 'GET' -and $path -eq '/api/me') {
        if ($null -eq $session) {
            Send-Json $Context 200 @{ authenticated = $false }
        } else {
            Send-Json $Context 200 @{ authenticated = $true; username = $session.Username; role = $session.Role; groups = $session.Groups }
        }
        return
    }

    if ($null -eq $session) {
        Send-Json $Context 401 @{ error = 'Sign in to continue.' }
        return
    }

    if ($method -eq 'GET' -and $path -eq '/api/search') {
        $query = [string]$request.QueryString['q']
        $matches = @(Get-MatchingRecords $query $session)
        if (-not [string]::IsNullOrWhiteSpace($query)) {
            [void]$session.History.Insert(0, @{ query = $query; at = [DateTime]::UtcNow.ToString('o'); resultCount = $matches.Count })
            while ($session.History.Count -gt 8) { $session.History.RemoveAt(8) }
        }
        $cards = @($matches | ForEach-Object { New-RecordCard $_ })
        Send-Json $Context 200 @{
            query = $query
            results = $cards
            summary = @(New-SourceSummary $matches)
            summaryMode = 'Extractive demo service; no external AI calls'
            total = $matches.Count
        }
        return
    }

    if ($method -eq 'GET' -and $path -eq '/api/history') {
        Send-Json $Context 200 @{ history = @($session.History.ToArray()) }
        return
    }

    if ($method -eq 'GET' -and $path -like '/api/documents/*') {
        $documentId = [Uri]::UnescapeDataString($path.Substring('/api/documents/'.Length))
        foreach ($record in (Get-VisibleRecords $session)) {
            $document = $record.documents | Where-Object { $_.id -eq $documentId } | Select-Object -First 1
            if ($null -ne $document) {
                Send-Json $Context 200 @{
                    id = $document.id
                    title = $document.title
                    category = $document.category
                    description = $document.description
                    body = $document.body
                    recordId = $record.id
                    product = $record.product
                    label = 'SYNTHETIC'
                }
                return
            }
        }
        Send-Json $Context 404 @{ error = 'Document not found or access denied.' }
        return
    }

    Send-Json $Context 404 @{ error = 'Endpoint not found.' }
}

foreach ($name in @('engineer', 'reviewer')) {
    $variable = if ($name -eq 'engineer') { 'P1_ENGINEER_PASSWORD' } else { 'P1_REVIEWER_PASSWORD' }
    $password = [Environment]::GetEnvironmentVariable($variable)
    if ([string]::IsNullOrWhiteSpace($password)) {
        $password = New-RandomToken
        Write-Host "Demo password for $name (generated for this run): $password"
    } elseif ($password.Length -lt 12) {
        throw "$variable must be at least 12 characters."
    }
    $role = if ($name -eq 'engineer') { 'Engineer' } else { 'Read-only reviewer' }
    $groups = if ($name -eq 'engineer') { @('Reliability', 'Validation') } else { @('Validation') }
    $accounts[$name] = @{ Role = $role; Groups = $groups; Password = New-PasswordRecord $password }
}

$listener.Start()
Write-Host "Failed Product Information Retrieval is running at http://127.0.0.1:$Port/"
Write-Host 'Synthetic records only. Stop with Ctrl+C.'

while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
        if ($context.Request.Url.AbsolutePath.StartsWith('/api/')) {
            Handle-Api $context
            continue
        }

        $relativePath = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath.TrimStart('/'))
        if ([string]::IsNullOrWhiteSpace($relativePath)) { $relativePath = 'index.html' }
        $file = [System.IO.Path]::GetFullPath((Join-Path $webRoot $relativePath))
        $webRootFull = [System.IO.Path]::GetFullPath($webRoot) + [System.IO.Path]::DirectorySeparatorChar
        if (-not $file.StartsWith($webRootFull, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) {
            Send-Response $context 404 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Not found'))
            continue
        }

        $extension = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
        $contentType = switch ($extension) {
            '.html' { 'text/html; charset=utf-8' }
            '.css' { 'text/css; charset=utf-8' }
            '.js' { 'text/javascript; charset=utf-8' }
            default { 'application/octet-stream' }
        }
        Send-Response $context 200 $contentType ([System.IO.File]::ReadAllBytes($file))
    } catch {
        if (-not $context.Response.OutputStream.CanWrite) { continue }
        try {
            Send-Json $context 500 @{ error = 'The local service encountered an unexpected error.' }
        } catch {
            $context.Response.Abort()
        }
        Write-Error $_
    }
}
