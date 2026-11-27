;; myers.wat — the forward Myers search from solve.js, in WebAssembly.
;;
;; The search is the reference's, step for step: rows of diagonals kept in
;; one flat buffer (row d starts at d * (d + 5) / 2 entries, a -1 sentinel,
;; its d + 1 diagonal values, a -1 sentinel), only diagonals with
;; |k - (n - m)| <= U - d visited, the deletion winning ties. The function
;; writes the rows to the buffer and the distance D and the final diagonal
;; kEnd to out[0] and out[1]; solve.js reads the path back down the rows
;; itself. a and b are the interned line ids, i32 arrays in memory.
;; Compiled with wabt (wat2wasm); the bytes are embedded in solve.js.

(module
  (memory (export "memory") 16 65536)

  (func (export "myers")
    (param $a i32) (param $n i32) (param $b i32) (param $m i32)
    (param $U i32) (param $buf i32) (param $out i32)
    (result i32)
    (local $x i32) (local $d i32) (local $k i32) (local $idx i32)
    (local $oC i32) (local $oP i32) (local $kLo i32) (local $kHi i32)
    (local $rem i32) (local $add i32) (local $canRem i32) (local $canAdd i32)
    (local $remPtr i32) (local $addPtr i32) (local $stoPtr i32)
    (local $byDel i32) (local $byIns i32) (local $X i32) (local $Y i32)
    (local $left i32) (local $kF i32) (local $D i32) (local $kEnd i32)
    (local $found i32)

    ;; kF = n - m
    (local.set $kF (i32.sub (local.get $n) (local.get $m)))

    ;; d = 0: the snake from the start, diagonal 0.
    (local.set $x (i32.const 0))
    (block $s0
      (loop $l0
        (br_if $s0 (i32.ge_s (local.get $x) (local.get $n)))
        (br_if $s0 (i32.ge_s (local.get $x) (local.get $m)))
        (br_if $s0 (i32.ne
          (i32.load (i32.add (local.get $a) (i32.shl (local.get $x) (i32.const 2))))
          (i32.load (i32.add (local.get $b) (i32.shl (local.get $x) (i32.const 2))))))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $l0)))
    ;; buf row 0: sentinel, x, sentinel.
    (i32.store (local.get $buf) (i32.const -1))
    (i32.store (i32.add (local.get $buf) (i32.const 4)) (local.get $x))
    (i32.store (i32.add (local.get $buf) (i32.const 8)) (i32.const -1))
    ;; Identical middle: D = 0.
    (if (i32.and (i32.ge_s (local.get $x) (local.get $n)) (i32.ge_s (local.get $x) (local.get $m)))
      (then
        (i32.store (local.get $out) (i32.const 0))
        (i32.store (i32.add (local.get $out) (i32.const 4)) (i32.const 0))
        (return (i32.const 0))))

    (local.set $D (i32.const -1))
    (local.set $kEnd (i32.const 0))
    (local.set $found (i32.const 0))
    (local.set $d (i32.const 1))
    (block $outer
      (loop $dloop
        (br_if $outer (i32.gt_s (local.get $d) (local.get $U)))
        ;; oC = buf + 4 * off(d), oP = buf + 4 * off(d - 1), off(d) = d * (d + 5) / 2.
        (local.set $oC (i32.add (local.get $buf)
          (i32.shl (i32.shr_u (i32.mul (local.get $d) (i32.add (local.get $d) (i32.const 5))) (i32.const 1)) (i32.const 2))))
        (local.set $oP (i32.add (local.get $buf)
          (i32.shl (i32.shr_u (i32.mul (i32.sub (local.get $d) (i32.const 1)) (i32.add (local.get $d) (i32.const 4))) (i32.const 1)) (i32.const 2))))
        ;; Sentinels for row d.
        (i32.store (local.get $oC) (i32.const -1))
        (i32.store (i32.add (local.get $oC) (i32.mul (i32.add (local.get $d) (i32.const 2)) (i32.const 4))) (i32.const -1))
        ;; k range: left = U - d; kLo = max(-d, kF - left); kHi = min(d, kF + left).
        (local.set $left (i32.sub (local.get $U) (local.get $d)))
        (local.set $kLo (i32.sub (local.get $kF) (local.get $left)))
        (if (i32.lt_s (local.get $kLo) (i32.sub (i32.const 0) (local.get $d)))
          (then (local.set $kLo (i32.sub (i32.const 0) (local.get $d)))))
        (local.set $kHi (i32.add (local.get $kF) (local.get $left)))
        (if (i32.gt_s (local.get $kHi) (local.get $d))
          (then (local.set $kHi (local.get $d))))
        ;; Parity: k has the parity of d.
        (if (i32.and (i32.sub (local.get $kLo) (local.get $d)) (i32.const 1))
          (then (local.set $kLo (i32.add (local.get $kLo) (i32.const 1)))))
        (if (i32.and (i32.sub (local.get $kHi) (local.get $d)) (i32.const 1))
          (then (local.set $kHi (i32.sub (local.get $kHi) (i32.const 1)))))
        (local.set $k (local.get $kLo))
        (local.set $idx (i32.shr_s (i32.add (local.get $kLo) (local.get $d)) (i32.const 1)))
        ;; Pointers into the rows, advancing 4 bytes per diagonal: the
        ;; (d-1)-paths at prev[idx] and prev[idx+1], the store at cur[1+idx].
        (local.set $remPtr (i32.add (local.get $oP) (i32.shl (local.get $idx) (i32.const 2))))
        (local.set $addPtr (i32.add (local.get $oP) (i32.shl (i32.add (local.get $idx) (i32.const 1)) (i32.const 2))))
        (local.set $stoPtr (i32.add (local.get $oC) (i32.shl (i32.add (local.get $idx) (i32.const 1)) (i32.const 2))))
        (block $kdone
          (loop $kloop
            (br_if $kdone (i32.gt_s (local.get $k) (local.get $kHi)))
            ;; The (d-1)-paths: k-1 at prev[idx], k+1 at prev[idx+1].
            (local.set $rem (i32.load (local.get $remPtr)))
            (local.set $add (i32.load (local.get $addPtr)))
            (local.set $canRem (i32.and
              (i32.ge_s (local.get $rem) (i32.const 0))
              (i32.lt_s (local.get $rem) (local.get $n))))
            (local.set $canAdd (i32.and
              (i32.ge_s (local.get $add) (i32.const 0))
              (i32.lt_s (i32.sub (i32.sub (local.get $add) (i32.const 1)) (local.get $k)) (local.get $m))))
            (if (i32.or (local.get $canRem) (local.get $canAdd))
              (then
                ;; The deletion's point against the insertion's: the deletion wins ties.
                (local.set $byDel (select (local.get $rem) (i32.const -2) (local.get $canRem)))
                (local.set $byIns (select (i32.sub (local.get $add) (i32.const 1)) (i32.const -2) (local.get $canAdd)))
                (local.set $X (select
                  (i32.add (local.get $rem) (i32.const 1))
                  (local.get $add)
                  (i32.ge_s (local.get $byDel) (local.get $byIns))))
                ;; The snake: every line equal in both, as far as it goes.
                (local.set $Y (i32.sub (local.get $X) (local.get $k)))
                (block $sn
                  (loop $sl
                    (br_if $sn (i32.ge_s (local.get $X) (local.get $n)))
                    (br_if $sn (i32.ge_s (local.get $Y) (local.get $m)))
                    (br_if $sn (i32.ne
                      (i32.load (i32.add (local.get $a) (i32.shl (local.get $X) (i32.const 2))))
                      (i32.load (i32.add (local.get $b) (i32.shl (local.get $Y) (i32.const 2))))))
                    (local.set $X (i32.add (local.get $X) (i32.const 1)))
                    (local.set $Y (i32.add (local.get $Y) (i32.const 1)))
                    (br $sl)))
                (i32.store (local.get $stoPtr) (local.get $X))
                (if (i32.and (i32.ge_s (local.get $X) (local.get $n)) (i32.ge_s (local.get $Y) (local.get $m)))
                  (then
                    (local.set $D (local.get $d))
                    (local.set $kEnd (local.get $k))
                    (local.set $found (i32.const 1))
                    (br $kdone))))
              (else
                (i32.store (local.get $stoPtr) (i32.const -1))))
            (local.set $k (i32.add (local.get $k) (i32.const 2)))
            (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
            (local.set $remPtr (i32.add (local.get $remPtr) (i32.const 4)))
            (local.set $addPtr (i32.add (local.get $addPtr) (i32.const 4)))
            (local.set $stoPtr (i32.add (local.get $stoPtr) (i32.const 4)))
            (br $kloop)))
        (br_if $outer (local.get $found))
        (local.set $d (i32.add (local.get $d) (i32.const 1)))
        (br $dloop)))

    (i32.store (local.get $out) (local.get $D))
    (i32.store (i32.add (local.get $out) (i32.const 4)) (local.get $kEnd))
    (return (local.get $D)))
)
