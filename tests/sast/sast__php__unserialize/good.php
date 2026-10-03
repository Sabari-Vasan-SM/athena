<?php
$prefs = unserialize($_COOKIE['prefs'], ['allowed_classes' => false]);
$items = unserialize($raw, ['allowed_classes' => [Item::class]]);
$fixed = unserialize('a:0:{}');
$json = json_decode($_COOKIE['prefs'], true);
// unserialize($_COOKIE['x']) is object injection
$doc = "unserialize(\$data)";
