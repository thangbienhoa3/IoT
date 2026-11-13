<?php
// Chỉ tạo cấu hình local, không in khóa cookie hoặc đọc thông tin xác thực.
$admin = getenv('KIT_ADMIN_ROOT');
$root = getenv('KIT_PROJECT_ROOT');
if (!$admin || !$root || !is_dir($admin . '/public')) {
    fwrite(STDERR, "Thiếu thư mục cấu hình local.\n");
    exit(1);
}
$secretPath = $admin . '/cookie-secret';
if (!file_exists($secretPath)) {
    file_put_contents($secretPath, bin2hex(random_bytes(32)), LOCK_EX);
    chmod($secretPath, 0600);
}
$secret = hex2bin(trim(file_get_contents($secretPath)));
if ($secret === false || strlen($secret) !== 32) {
    fwrite(STDERR, "Khóa cookie local không hợp lệ.\n");
    exit(1);
}
$config = "<?php\n";
$config .= '$cfg[\'blowfish_secret\'] = ' . var_export($secret, true) . ";\n";
$config .= '$cfg[\'TempDir\'] = ' . var_export($admin . '/tmp', true) . ";\n";
$config .= <<<'CONFIG'
$cfg['DefaultLang'] = 'vi';
$cfg['VersionCheck'] = false;
$cfg['AllowArbitraryServer'] = false;
$cfg['Servers'][1]['verbose'] = 'Kit Console — MariaDB local';
$cfg['Servers'][1]['auth_type'] = 'cookie';
$cfg['Servers'][1]['host'] = 'localhost';
$cfg['Servers'][1]['AllowNoPassword'] = true;
$cfg['Servers'][1]['only_db'] = ['door_local'];
$cfg['Servers'][1]['AllowDeny']['order'] = 'explicit';
$cfg['Servers'][1]['AllowDeny']['rules'] = ['allow root from 127.0.0.1'];
CONFIG;
$config .= "\n" . '$cfg[\'Servers\'][1][\'socket\'] = ' . var_export($root . '/.local/kit-console/mariadb/server.sock', true) . ";\n";
file_put_contents($admin . '/public/config.inc.php', $config, LOCK_EX);
chmod($admin . '/public/config.inc.php', 0600);
