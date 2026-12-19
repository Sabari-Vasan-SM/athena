<?php
require __DIR__ . '/vendor/autoload.php';
require_once 'config.php';
include_once dirname(__FILE__) . '/lib.php';
spl_autoload_register(function ($class) {
    $file = __DIR__ . '/src/' . str_replace('\\', '/', $class) . '.php';
    if (file_exists($file)) {
        require $file;
    }
});
$allowed = ['home', 'about'];
if (in_array($page, $allowed, true)) {
    include "pages/$page.php";
}
// include $_GET['page'] is local file inclusion
$doc = "require \$_GET['x']";
