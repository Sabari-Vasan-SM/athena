<?php
system("ping -c 1 " . escapeshellarg($_GET['host']));
exec('uptime', $lines);
$host = $_GET['host'];
// system("ping " . $_GET['host']) is command injection
$doc = "shell_exec(\$_GET['x'])";
$root = shell_exec("ls " . $_SERVER['DOCUMENT_ROOT']);
$preg = preg_match('/x/', $_GET['q']);
