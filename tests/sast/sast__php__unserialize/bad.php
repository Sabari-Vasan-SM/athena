<?php
$prefs = unserialize($_COOKIE['prefs']); // ruleid
$data = base64_decode($_POST['state']);
$state = unserialize($data); // ruleid
$obj = unserialize($cached, ['allowed_classes' => true]); // ruleid
