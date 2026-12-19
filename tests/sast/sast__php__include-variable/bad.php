<?php
include $_GET['page']; // ruleid
require_once("modules/" . $_REQUEST['module'] . ".php"); // ruleid
$tpl = $_GET['tpl'];
include "templates/$tpl.php"; // ruleid
include __DIR__ . '/pages/' . $page . '.php'; // ruleid
