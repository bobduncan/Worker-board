# B1831: lag beside a go-live on Low (fix of B1791)

Run only in a Low period (data/cpu.json level "low"), when chat 1 times a go-live inside it.

1. Baseline, Low with the test slot empty:
   node tools/perf/lag-probe.mjs --seconds 180 --label low-idle --out logs/b1831/lag.jsonl
2. Beside the go-live, about 30 min into its main run (still on Low):
   node tools/perf/lag-probe.mjs --seconds 180 --label low-golive --out logs/b1831/lag.jsonl
3. Send chat 1 both p99 values (baseline about 15 ms).

Rule (chat 1): the go-live's p99 must be no worse than the Low baseline. A run that raises it is stopped, not lengthened.
