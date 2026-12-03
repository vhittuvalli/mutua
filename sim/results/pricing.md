# Experiment 5: flat vs risk-based pricing

30 runs x 10 years x 1,000 drivers per scheme, each scaled to collect the same total premiums as the contract. Group columns are the subsidy index: claims received per $ of net premium (premiums - refunds), relative to the whole pool. 1.0 = pays its own way, >1 = subsidized by others, <1 = subsidizing others. Spread = most-subsidized / least-subsidized group. Fraudsters' claims include approved fakes. Not modeled: under unfair pricing, overcharged safe drivers would leave (adverse selection), making it worse.

| scheme | monthly premium (before history) | safe | average | risky | fraudster | cheap car (<$15k) | expensive car (>$30k) | max/min spread | safe net cost / yr | risky net cost / yr | refund rate |
|---|---|---|---|---|---|---|---|---|---|---|---|
| flat | $26.36 + 0.000% of value | 0.67 | 1.01 | 2.14 | 0.89 | 0.50 | 1.74 | 4.3x | $257 | $283 | 17.0% |
| value only | $4.80 + 0.096% of value | 0.67 | 1.01 | 2.13 | 0.91 | 0.84 | 1.05 | 3.2x | $258 | $286 | 17.2% |
| history only | $27.49 + 0.000% of value | 0.69 | 1.01 | 1.92 | 0.86 | 0.50 | 1.74 | 3.9x | $248 | $315 | 16.9% |
| value + history (contract) | $5.00 + 0.100% of value | 0.70 | 1.01 | 1.92 | 0.88 | 0.84 | 1.05 | 2.8x | $249 | $318 | 17.1% |
