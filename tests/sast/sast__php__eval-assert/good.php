<?php
eval('return 1 + 2;');
assert($count > 0);
assert(is_array($items), 'items must be an array');
$this->assertEquals(1, $x);
// eval($_GET['code']) would be remote code execution
$doc = "never eval(\$code)";
class Calc {
    public function eval($expr) { return 0; }
}
$calc->eval($input);
