<?php
// Chặn Host lạ để trang quản trị loopback không nhận DNS rebinding.
$host = strtolower($_SERVER['HTTP_HOST'] ?? '');
if (($_SERVER['REMOTE_ADDR'] ?? '') !== '127.0.0.1'
    || !in_array($host, ['127.0.0.1:8081', 'localhost:8081'], true)) {
    http_response_code(403);
    exit('Forbidden');
}
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');
if (preg_match('~^/setup(?:/|$)~', $path)) {
    http_response_code(403);
    exit('Forbidden');
}
return false;
