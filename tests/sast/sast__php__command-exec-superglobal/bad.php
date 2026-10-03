<?php
system("ping -c 1 " . $_GET['host']); // ruleid
$out = shell_exec("nslookup {$_POST['domain']}"); // ruleid
exec('ls ' . $_REQUEST['dir'], $lines); // ruleid
passthru("cat /var/log/" . $_COOKIE['log']); // ruleid
$list = `ls $_GET[path]`; // ruleid
$h = popen("whois " . $_SERVER['HTTP_X_DOMAIN'], 'r'); // ruleid
