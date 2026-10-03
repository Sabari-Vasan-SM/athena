<?php
$stmt = $pdo->prepare("SELECT * FROM users WHERE id = ?");
$stmt->execute([$_GET['id']]);
$r = mysqli_query($conn, "SELECT * FROM users WHERE active = 1");
$r = $mysqli->query("SELECT * FROM users WHERE id = " . intval($_GET['id']));
$r = $wpdb->query("DELETE FROM {$wpdb->prefix}sessions WHERE expired = 1");
$r = $pdo->query($sql);
// mysqli_query($conn, "SELECT ... " . $_GET['id']) is SQL injection
$doc = "->query(\"SELECT $x\")";
