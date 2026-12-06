#!/usr/bin/perl
# Failed Product Information Retrieval: local server for macOS.
#
# This is the macOS counterpart of server.ps1 (the Windows server). It serves the same
# wwwroot/ dashboard and the same /api endpoints, with the same accounts, sessions,
# access-group checks, and synthetic data. It uses only modules that ship with the Perl
# that comes with macOS, so nothing needs to be installed.
#
# Start it through start.cmd, which picks this file on macOS and server.ps1 on Windows:
#   sh start.cmd
# or directly:
#   perl server.pl [-Port 5080]
#
# Keep the behaviour of this file and server.ps1 in step when either one changes.

use strict;
use warnings;

use Cwd qw(abs_path);
use Digest::SHA qw(hmac_sha256);
use Encode qw(decode encode);
use File::Basename qw(dirname);
use File::Spec;
use IO::Select;
use IO::Socket::INET;
use JSON::PP;
use MIME::Base64 qw(encode_base64);
use POSIX qw(strftime);
use Socket qw(SOMAXCONN);
use Time::HiRes qw(time);

$| = 1;
$SIG{PIPE} = 'IGNORE';    # A browser that disconnects early must not stop the server.

use constant {
    PBKDF2_ITERATIONS   => 180000,
    SESSION_SECONDS     => 8 * 60 * 60,
    LOCKOUT_SECONDS     => 15 * 60,
    MAX_FAILED_LOGINS   => 5,
    MAX_HEADER_BYTES    => 64 * 1024,
    MAX_BODY_BYTES      => 1024 * 1024,
    REQUEST_TIMEOUT     => 15,
};

my $Port = 5080;
while (@ARGV) {
    my $arg = shift @ARGV;
    if ($arg =~ /^--?port$/i && @ARGV) { $Port = shift @ARGV; }
    elsif ($arg =~ /^--?port[=:](.+)$/i) { $Port = $1; }
    elsif ($arg =~ /^\d+$/) { $Port = $arg; }
    else { die "Unknown argument: $arg\nUsage: perl server.pl [-Port 5080]\n"; }
}
die "Port must be a number from 1 to 65535.\n" unless $Port =~ /^\d+$/ && $Port >= 1 && $Port <= 65535;
$Port += 0;

my $root = dirname(abs_path(__FILE__));
my $webRoot = abs_path(File::Spec->catdir($root, 'wwwroot'));
my $dataPath = File::Spec->catfile($root, 'data', 'records.json');
my $hostName = $Port == 80 ? '127.0.0.1' : "127.0.0.1:$Port";
my $allowedOrigin = "http://$hostName";
my $contentSecurityPolicy = "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

my $json = JSON::PP->new->utf8->canonical;
my $records = do {
    open my $fh, '<:raw', $dataPath or die "Cannot read $dataPath: $!\n";
    local $/;
    my $text = <$fh>;
    close $fh;
    $text =~ s/^\xEF\xBB\xBF//;
    $json->decode($text);
};
my %sessions;
my %failedLogins;
my %accounts;

sub random_bytes {
    my ($count) = @_;
    open my $fh, '<:raw', '/dev/urandom' or die "Cannot open /dev/urandom: $!\n";
    my $read = read($fh, my $bytes, $count);
    close $fh;
    die "Could not read random bytes.\n" unless defined $read && $read == $count;
    return $bytes;
}

sub new_random_token {
    my $token = encode_base64(random_bytes(32), '');
    $token =~ tr{+/}{-_};
    $token =~ s/=+\z//;
    return $token;
}

# PBKDF2-HMAC-SHA256 with a 32-byte result, matching Rfc2898DeriveBytes in server.ps1.
sub derive_password_hash {
    my ($password, $salt) = @_;
    my $key = encode('UTF-8', $password);
    my $block = hmac_sha256($salt . pack('N', 1), $key);
    my $result = $block;
    for (2 .. PBKDF2_ITERATIONS) {
        $block = hmac_sha256($block, $key);
        $result ^= $block;
    }
    return $result;
}

sub new_password_record {
    my ($password) = @_;
    my $salt = random_bytes(16);
    return { Salt => $salt, Hash => derive_password_hash($password, $salt) };
}

sub test_password {
    my ($password, $stored) = @_;
    my $actual = derive_password_hash($password, $stored->{Salt});
    my $difference = 0;
    for my $i (0 .. length($actual) - 1) {
        $difference |= ord(substr($actual, $i, 1)) ^ ord(substr($stored->{Hash}, $i, 1));
    }
    return $difference == 0;
}

sub status_text {
    my %text = (
        200 => 'OK', 400 => 'Bad Request', 401 => 'Unauthorized', 403 => 'Forbidden',
        404 => 'Not Found', 413 => 'Payload Too Large', 429 => 'Too Many Requests',
        431 => 'Request Header Fields Too Large', 500 => 'Internal Server Error',
        501 => 'Not Implemented',
    );
    return $text{$_[0]} // 'Error';
}

# Handlers return a response: [status, content type, body bytes, extra header lines].
sub text_response {
    my ($status, $message) = @_;
    return [$status, 'text/plain; charset=utf-8', encode('UTF-8', $message), []];
}

sub json_response {
    my ($status, $value, @headers) = @_;
    return [$status, 'application/json; charset=utf-8', $json->encode($value), \@headers];
}

sub write_response {
    my ($socket, $response) = @_;
    my ($status, $contentType, $body, $headers) = @$response;
    my $data = "HTTP/1.1 $status " . status_text($status) . "\r\n"
        . "Content-Type: $contentType\r\n"
        . 'Content-Length: ' . length($body) . "\r\n"
        . "Cache-Control: no-store\r\n"
        . "X-Content-Type-Options: nosniff\r\n"
        . "Referrer-Policy: no-referrer\r\n"
        . "Content-Security-Policy: $contentSecurityPolicy\r\n"
        . join('', map { "$_\r\n" } @$headers)
        . "Connection: close\r\n\r\n"
        . $body;
    my $offset = 0;
    while ($offset < length $data) {
        my $written = syswrite($socket, $data, length($data) - $offset, $offset);
        last unless defined $written && $written > 0;
        $offset += $written;
    }
}

sub url_decode {
    my ($value, $plusIsSpace) = @_;
    $value =~ tr/+/ / if $plusIsSpace;
    $value =~ s/%([0-9A-Fa-f]{2})/chr(hex($1))/ge;
    # Like .NET's URL decoding, read bytes that are not valid UTF-8 as Latin-1.
    my $copy = $value;
    my $decoded = eval { decode('UTF-8', $copy, Encode::FB_CROAK) };
    return defined $decoded ? $decoded : decode('ISO-8859-1', $value);
}

sub query_parameter {
    my ($query, $name) = @_;
    for my $pair (split /&/, $query) {
        my ($key, $value) = split /=/, $pair, 2;
        return url_decode($value // '', 1) if url_decode($key // '', 1) eq $name;
    }
    return '';
}

sub request_cookie {
    my ($request, $name) = @_;
    for my $pair (split /;\s*/, $request->{headers}{cookie} // '') {
        my ($key, $value) = split /=/, $pair, 2;
        return $value // '' if defined $key && $key eq $name;
    }
    return undef;
}

# Returns undef while the request is incomplete, then a request hash (or { error => status }).
sub parse_request {
    my ($buffer) = @_;
    my $headerEnd = index($buffer, "\r\n\r\n");
    return undef if $headerEnd < 0;
    my @lines = split /\r\n/, substr($buffer, 0, $headerEnd);
    my ($method, $target) = (shift(@lines) // '') =~ m{^([A-Z]+) (\S+) HTTP/1\.[01]$}
        or return { error => 400 };
    my %headers;
    for my $line (@lines) {
        my ($name, $value) = $line =~ /^([^:\s]+):[ \t]*(.*?)[ \t]*$/ or return { error => 400 };
        $name = lc $name;
        my $separator = $name eq 'cookie' ? '; ' : ', ';
        $headers{$name} = exists $headers{$name} ? "$headers{$name}$separator$value" : $value;
    }
    return { error => 501 } if exists $headers{'transfer-encoding'};
    my $length = $headers{'content-length'} // 0;
    return { error => 400 } unless $length =~ /^\d+$/;
    return { error => 413 } if $length > MAX_BODY_BYTES;
    my $bodyStart = $headerEnd + 4;
    return undef if length($buffer) < $bodyStart + $length;
    my ($path, $query) = split /\?/, $target, 2;
    return {
        method  => $method,
        path    => $path,
        query   => $query // '',
        headers => \%headers,
        body    => substr($buffer, $bodyStart, $length),
    };
}

sub get_session {
    my ($request) = @_;
    my $key = request_cookie($request, 'p1_session');
    return undef unless defined $key && exists $sessions{$key};
    my $session = $sessions{$key};
    if ($session->{Expires} < time) {
        delete $sessions{$key};
        return undef;
    }
    $session->{Expires} = time + SESSION_SECONDS;
    return $session;
}

sub get_visible_records {
    my ($session) = @_;
    my %allowed = map { lc($_) => 1 } @{ $session->{Groups} };
    return grep {
        my $candidate = $_;
        grep { $allowed{lc $_} } @{ $candidate->{accessGroups} || [] };
    } @$records;
}

sub get_matching_records {
    my ($query, $session) = @_;
    my @visible = get_visible_records($session);
    if ($query !~ /\S/) { return @visible > 6 ? @visible[0 .. 5] : @visible; }
    my @terms = grep { length } split /\s+/, lc $query;
    return grep {
        my $record = $_;
        my $haystack = lc join ' ',
            (map { $record->{$_} // '' } qw(id product component partNumber failureDescription analysis testResults)),
            join(' ', map { ($_->{title} // '', $_->{category} // '', $_->{description} // '') } @{ $record->{documents} || [] });
        grep { index($haystack, $_) >= 0 } @terms;
    } @visible;
}

sub new_record_card {
    my ($record) = @_;
    return {
        id                 => $record->{id},
        product            => $record->{product},
        component          => $record->{component},
        partNumber         => $record->{partNumber},
        date               => $record->{date},
        failureDescription => $record->{failureDescription},
        analysis           => $record->{analysis},
        testResults        => $record->{testResults},
        documents          => [ map { +{ id => $_->{id}, title => $_->{title}, category => $_->{category}, description => $_->{description} } } @{ $record->{documents} || [] } ],
        label              => 'SYNTHETIC',
    };
}

sub first_document_of_category {
    my ($record, $category) = @_;
    my ($document) = grep { lc($_->{category} // '') eq lc $category } @{ $record->{documents} || [] };
    return $document;
}

sub new_source_summary {
    my @statements;
    for my $record (@_) {
        my $failureDocument = first_document_of_category($record, 'Failure analysis');
        my $testDocument = first_document_of_category($record, 'Test report');
        if ($failureDocument) {
            push @statements, {
                text    => "$record->{id} records: $record->{failureDescription}",
                sources => [ { id => $failureDocument->{id}, title => $failureDocument->{title} } ],
            };
        }
        if ($testDocument) {
            push @statements, {
                text    => "The archived test record states: $record->{testResults}",
                sources => [ { id => $testDocument->{id}, title => $testDocument->{title} } ],
            };
        }
    }
    return \@statements;
}

sub utc_timestamp {
    my $now = time;
    my $seconds = int $now;
    return strftime('%Y-%m-%dT%H:%M:%S', gmtime $seconds) . sprintf('.%03dZ', int(($now - $seconds) * 1000));
}

sub handle_api {
    my ($request) = @_;
    my $path = lc $request->{path};
    my $method = $request->{method};

    if ($method eq 'POST' && ($path eq '/api/login' || $path eq '/api/logout')) {
        my $origin = $request->{headers}{origin};
        if (defined $origin && length $origin && lc $origin ne $allowedOrigin) {
            return json_response(403, { error => 'Cross-origin requests are not allowed.' });
        }
    }

    if ($method eq 'POST' && $path eq '/api/login') {
        my $ip = $request->{ip};
        my $failed = $failedLogins{$ip};
        if ($failed && $failed->{Until} > time && $failed->{Count} >= MAX_FAILED_LOGINS) {
            return json_response(429, { error => 'Too many attempts. Try again in 15 minutes.' });
        }
        my $body = $json->decode($request->{body});
        $body = {} unless ref $body eq 'HASH';
        my $username = ref $body->{username} ? '' : ($body->{username} // '');
        my $password = ref $body->{password} ? '' : ($body->{password} // '');
        $username =~ s/^\s+|\s+$//g;
        $username = lc $username;
        if (exists $accounts{$username} && test_password($password, $accounts{$username}{Password})) {
            delete $failedLogins{$ip};
            my $token = new_random_token();
            my $account = $accounts{$username};
            $sessions{$token} = {
                Username => $username,
                Role     => $account->{Role},
                Groups   => $account->{Groups},
                History  => [],
                Expires  => time + SESSION_SECONDS,
            };
            return json_response(200, { username => $username, role => $account->{Role}, groups => $account->{Groups} },
                "Set-Cookie: p1_session=$token; Path=/; HttpOnly; SameSite=Strict; Max-Age=" . SESSION_SECONDS);
        }
        if (!$failed || $failed->{Until} < time) {
            $failedLogins{$ip} = { Count => 0, Until => time + LOCKOUT_SECONDS };
        }
        $failedLogins{$ip}{Count}++;
        return json_response(401, { error => 'Invalid username or password.' });
    }

    if ($method eq 'POST' && $path eq '/api/logout') {
        my $token = request_cookie($request, 'p1_session');
        delete $sessions{$token} if defined $token;
        return json_response(200, { ok => JSON::PP::true },
            'Set-Cookie: p1_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    }

    my $session = get_session($request);
    if ($method eq 'GET' && $path eq '/api/me') {
        return json_response(200, { authenticated => JSON::PP::false }) unless $session;
        return json_response(200, {
            authenticated => JSON::PP::true,
            username      => $session->{Username},
            role          => $session->{Role},
            groups        => $session->{Groups},
        });
    }

    return json_response(401, { error => 'Sign in to continue.' }) unless $session;

    if ($method eq 'GET' && $path eq '/api/search') {
        my $query = query_parameter($request->{query}, 'q');
        my @matches = get_matching_records($query, $session);
        if ($query =~ /\S/) {
            unshift @{ $session->{History} }, { query => $query, at => utc_timestamp(), resultCount => 0 + @matches };
            splice @{ $session->{History} }, 8 if @{ $session->{History} } > 8;
        }
        return json_response(200, {
            query       => $query,
            results     => [ map { new_record_card($_) } @matches ],
            summary     => new_source_summary(@matches),
            summaryMode => 'Extractive demo service; no external AI calls',
            total       => 0 + @matches,
        });
    }

    if ($method eq 'GET' && $path eq '/api/history') {
        return json_response(200, { history => [ @{ $session->{History} } ] });
    }

    if ($method eq 'GET' && index($path, '/api/documents/') == 0) {
        my $documentId = url_decode(substr($request->{path}, length '/api/documents/'), 0);
        for my $record (get_visible_records($session)) {
            my ($document) = grep { lc($_->{id} // '') eq lc $documentId } @{ $record->{documents} || [] };
            next unless $document;
            return json_response(200, {
                id          => $document->{id},
                title       => $document->{title},
                category    => $document->{category},
                description => $document->{description},
                body        => $document->{body},
                recordId    => $record->{id},
                product     => $record->{product},
                label       => 'SYNTHETIC',
            });
        }
        return json_response(404, { error => 'Document not found or access denied.' });
    }

    return json_response(404, { error => 'Endpoint not found.' });
}

sub handle_static {
    my ($request) = @_;
    my $relativePath = url_decode($request->{path}, 0);
    $relativePath =~ s{^/+}{};
    $relativePath = 'index.html' if $relativePath !~ /\S/;
    my @segments = grep { length } split m{[/\\]}, encode('UTF-8', $relativePath);
    return text_response(404, 'Not found') if !@segments || grep { $_ eq '..' || /\0/ } @segments;
    my $candidate = File::Spec->catfile($webRoot, @segments);
    my $file = -f $candidate ? abs_path($candidate) : undef;
    return text_response(404, 'Not found') unless defined $file && index($file, "$webRoot/") == 0 && -f $file;

    my ($extension) = $file =~ /(\.[^.\/]+)\z/;
    my %contentTypes = (
        '.html' => 'text/html; charset=utf-8',
        '.css'  => 'text/css; charset=utf-8',
        '.js'   => 'text/javascript; charset=utf-8',
    );
    open my $fh, '<:raw', $file or return text_response(404, 'Not found');
    local $/;
    my $body = <$fh>;
    close $fh;
    return [200, $contentTypes{lc($extension // '')} // 'application/octet-stream', $body // '', []];
}

sub handle_request {
    my ($request) = @_;
    # Like the HttpListener prefix in server.ps1, answer only requests addressed to 127.0.0.1:<port>.
    return text_response(400, 'Bad Request - Invalid Hostname') unless lc($request->{headers}{host} // '') eq $hostName;
    my $response = eval {
        index($request->{path}, '/api/') == 0 ? handle_api($request) : handle_static($request);
    };
    return $response if $response;
    warn "Error handling $request->{method} $request->{path}: " . ($@ || 'no response') . "\n";
    return json_response(500, { error => 'The local service encountered an unexpected error.' });
}

my $listener = IO::Socket::INET->new(
    LocalAddr => '127.0.0.1',
    LocalPort => $Port,
    Proto     => 'tcp',
    Listen    => SOMAXCONN,
    ReuseAddr => 1,
) or die "Could not listen on http://$hostName/ (" . ($@ || $!) . "). Is the server already running, or is the port in use?\n";

for my $name (qw(engineer reviewer)) {
    my $variable = $name eq 'engineer' ? 'P1_ENGINEER_PASSWORD' : 'P1_REVIEWER_PASSWORD';
    my $password = decode('UTF-8', $ENV{$variable} // '');
    if ($password !~ /\S/) {
        $password = new_random_token();
        print "Demo password for $name (generated for this run): $password\n";
    } elsif (length($password) < 12) {
        die "$variable must be at least 12 characters.\n";
    }
    my $role = $name eq 'engineer' ? 'Engineer' : 'Read-only reviewer';
    my $groups = $name eq 'engineer' ? ['Reliability', 'Validation'] : ['Validation'];
    $accounts{$name} = { Role => $role, Groups => $groups, Password => new_password_record($password) };
}

print "Failed Product Information Retrieval is running at http://$hostName/\n";
print "Synthetic records only. Stop with Ctrl+C.\n";

# One request at a time, like server.ps1, but a connection that has not finished sending
# its request (a browser preconnect, for example) does not hold up the others.
my $select = IO::Select->new($listener);
my %connections;

sub close_connection {
    my ($socket) = @_;
    delete $connections{ fileno($socket) // -1 };
    $select->remove($socket);
    close $socket;
}

while (1) {
    for my $handle ($select->can_read(1)) {
        if ($handle == $listener) {
            my $client = $listener->accept or next;
            $client->blocking(0);
            $select->add($client);
            $connections{ fileno $client } = { socket => $client, buffer => '', opened => time };
            next;
        }

        my $connection = $connections{ fileno $handle };
        unless ($connection) { close_connection($handle); next; }
        my $read = sysread($handle, my $chunk, 65536);
        if (!defined $read) {
            next if $!{EAGAIN} || $!{EWOULDBLOCK} || $!{EINTR};
            close_connection($handle);
            next;
        }
        if ($read == 0) { close_connection($handle); next; }
        $connection->{buffer} .= $chunk;

        my $request = parse_request($connection->{buffer});
        if (!$request && length($connection->{buffer}) > MAX_HEADER_BYTES && index($connection->{buffer}, "\r\n\r\n") < 0) {
            $request = { error => 431 };
        }
        next unless $request;

        $request->{ip} = $handle->peerhost // '';
        my $response = $request->{error}
            ? text_response($request->{error}, status_text($request->{error}))
            : handle_request($request);
        $handle->blocking(1);
        write_response($handle, $response);
        close_connection($handle);
    }

    my $now = time;
    for my $connection (values %connections) {
        close_connection($connection->{socket}) if $now - $connection->{opened} > REQUEST_TIMEOUT;
    }
}
