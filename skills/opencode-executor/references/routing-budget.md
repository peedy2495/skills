# Project routing budgets

Read for additional project restrictions/admission failures; [model-routing.md](model-routing.md) owns shared defaults. With common setup, provider remainder and global reservations govern every project; no local budget file is required. Optional `.agents/budget.json` only tightens capacity and cannot allocate additional credit. Schema example, never spending advice:

```json
{
  "schema_version":1,"period":"project-period-id","credit_unit":"microUSD","enforcement":"estimated",
  "project":{"tokens":1000000,"credits":10000000},
  "per_run":{"tokens":100000,"credits":1000000},
  "phases":{
    "implementation":{"tokens":600000,"credits":6000000},
    "fallback":{"tokens":100000,"credits":1000000},
    "repair":{"tokens":100000,"credits":1000000},
    "validation":{"tokens":100000,"credits":1000000},
    "specialist":{"tokens":100000,"credits":1000000}
  },
  "reserves":{"repair":{"tokens":100000,"credits":1000000},"validation":{"tokens":100000,"credits":1000000}},
  "specialist_limits":[]
}
```

Project/phase caps accumulate per period; `per_run` caps each reservation. Specialist phase also requires exact `{"model":"provider/id","variant":null,"limit":{"tokens":100000,"credits":1000000}}` in `specialist_limits`, cumulative per combination.

Reserve whole estimated execution × `reserve_multiplier`. Unspent repair/validation reserves exclude implementation/fallback/specialist starts. Each protected phase may spend its own reserve while preserving the other. Verified Free records zero monetary usage and is exempt from monetary caps/reserves, including after prior paid overruns. Token caps and specialist authorization still apply. Unknown usage retains reservations per unit. Rates/credits need a common explicit unit; updater converts CLI USD/million to integer microUSD. Estimates prove neither charged credits, Go balance nor provider invoice. Each managed supervisor or worker run has separate usage and reservations. Host GPT turns and outside tools remain outside this ledger.

Only `enforcement=estimated` works: reservations technically gate managed starts, never cap individual requests/stop in-flight spend. Overruns reduce later availability. Hard enforcement fails closed pending a proven adapter. Phase reserves cannot make an autonomous model postpone spending until testing.

[Shared credits](credits.md) are authoritative in common routing; optional project limits must also pass. Without a local budget, the internal `provider-only` ledger mode tracks execution history but grants no capacity. It cannot be supplied as a public budget override. Recovery/period changes require [routing-safety.md](routing-safety.md); no automatic ledger reset.
