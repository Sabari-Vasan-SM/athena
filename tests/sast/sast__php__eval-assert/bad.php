<?php
$code = $_POST['code'];
eval($code); // ruleid
eval("return " . $_GET['expr'] . ";"); // ruleid
assert("strlen('$input') > 3"); // ruleid
$fn = create_function('$a', 'return $a * ' . $_GET['factor'] . ';'); // ruleid
