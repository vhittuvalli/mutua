# Experiment 4: fraud ring size vs jury capture and profit

300 registered jurors. Each ring member pays a $20k-car premium ($300/yr) and files one $9,000 fake claim a year. Ignores the 25% per-claim cap and safety penalties, so it overstates the ring's profit. The last column adds the contract's claimant bond (10%, max $1,000: $900 here), lost on every fake that's caught.

| ring members | share of jurors | capture chance (exact) | capture (simulated) | fraud income / yr | ring's premiums / yr | net / yr (no bond) | net / yr with bond |
|---|---|---|---|---|---|---|---|
| 1 | 0% | 0.00% | 0.00% | $0 | $300 | $-300 | $-1,200 |
| 5 | 2% | 0.00% | 0.00% | $0 | $1,500 | $-1,500 | $-6,000 |
| 10 | 3% | 0.02% | 0.01% | $17 | $3,000 | $-2,983 | $-11,982 |
| 20 | 7% | 0.20% | 0.20% | $364 | $6,000 | $-5,636 | $-23,600 |
| 30 | 10% | 0.72% | 0.62% | $1,952 | $9,000 | $-7,048 | $-33,853 |
| 45 | 15% | 2.41% | 2.38% | $9,772 | $13,500 | $-3,728 | $-43,251 |
| 60 | 20% | 5.44% | 5.35% | $29,349 | $18,000 | $+11,349 | $-39,716 |
| 90 | 30% | 15.82% | 15.73% | $128,144 | $27,000 | $+101,144 | $+32,958 |
| 120 | 40% | 31.28% | 31.05% | $337,811 | $36,000 | $+301,811 | $+227,593 |
| 150 | 50% | 49.68% | 49.45% | $670,738 | $45,000 | $+625,738 | $+557,812 |
