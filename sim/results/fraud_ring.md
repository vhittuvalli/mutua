# Experiment 4: fraud ring size vs jury capture and profit

300 registered jurors. Each ring member pays a $20k-car premium ($300/yr) and files one $9,000 fake claim a year. Ignores the 25% per-claim cap and safety penalties, so it overstates the ring's profit. The last column adds the contract's claimant bond (10%, max $500: $500 here), lost on every fake that's caught.

| ring members | share of jurors | capture chance (exact) | capture (simulated) | fraud income / yr | ring's premiums / yr | net / yr (no bond) | net / yr with bond |
|---|---|---|---|---|---|---|---|
| 1 | 0% | 0.00% | 0.00% | $0 | $300 | $-300 | $-800 |
| 5 | 2% | 0.00% | 0.00% | $0 | $1,500 | $-1,500 | $-4,000 |
| 10 | 3% | 0.02% | 0.01% | $17 | $3,000 | $-2,983 | $-7,982 |
| 20 | 7% | 0.20% | 0.20% | $364 | $6,000 | $-5,636 | $-15,616 |
| 30 | 10% | 0.72% | 0.62% | $1,952 | $9,000 | $-7,048 | $-21,939 |
| 45 | 15% | 2.41% | 2.38% | $9,772 | $13,500 | $-3,728 | $-25,686 |
| 60 | 20% | 5.44% | 5.35% | $29,349 | $18,000 | $+11,349 | $-17,020 |
| 90 | 30% | 15.82% | 15.73% | $128,144 | $27,000 | $+101,144 | $+63,263 |
| 120 | 40% | 31.28% | 31.05% | $337,811 | $36,000 | $+301,811 | $+260,579 |
| 150 | 50% | 49.68% | 49.45% | $670,738 | $45,000 | $+625,738 | $+588,002 |
