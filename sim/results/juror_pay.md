# Experiment 3: juror pay schemes

Expected profit per claim for one juror when the other 4 are diligent. 200,000 simulated claims, 5% fake, diligent jurors 90% accurate. Profits include the juror's share of the refund pot lost to approved fakes (1,000 members); the 'refund pot effect' column is how much of the diligent-vs-lazy gap that accounts for. Not modeled: a bond makes a correct deny pay more than a correct approve, which could tilt jurors toward deny on toss-up claims (jurors here have fixed accuracy).

| scheme | diligent (after $4 effort) | lazy (always approve) | no-show | diligence pays by | of which: refund pot effect | best strategy |
|---|---|---|---|---|---|---|
| flat $5 + penalties (no bond) | $+0.51 | $+5.24 | $-10.00 | $-4.73 | $+0.011 | lazy |
| penalties only | $-4.00 | $+0.49 | $-10.00 | $-4.49 | $+0.011 | lazy |
| 0.5% of claim + penalties | $+13.23 | $+17.04 | $-10.00 | $-3.81 | $+0.012 | lazy |
| flat $5, no penalties | $+0.51 | $+4.73 | $-0.00 | $-4.22 | $+0.011 | lazy |
| 5% bond, all to deny-voters | $+5.81 | $+5.24 | $-10.00 | $+0.57 | $+0.011 | diligent |
| 10% bond, all to deny-voters | $+11.08 | $+5.25 | $-10.00 | $+5.83 | $+0.011 | diligent |
| 10% bond <= $500, half to deny-voters | $+3.09 | $+5.24 | $-10.00 | $-2.15 | $+0.011 | lazy |
| 10% bond <= $1,000, all to deny-voters (contract) | $+8.90 | $+5.24 | $-10.00 | $+3.66 | $+0.012 | diligent |
