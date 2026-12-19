<?php
$id = $_GET['id'];
$r = mysqli_query($conn, "SELECT * FROM users WHERE id = " . $_GET['id']); // ruleid
$r = $mysqli->query("SELECT * FROM users WHERE name = '$name'"); // ruleid
$r = $pdo->query("SELECT * FROM posts WHERE id = $id"); // ruleid
$r = pg_query($db, "DELETE FROM sessions WHERE token = '" . $token . "'"); // ruleid
$r = mysql_query("SELECT * FROM t WHERE a = '{$_POST['a']}'"); // ruleid
