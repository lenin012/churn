# Integration tests parked

The owner's 2027-01-01 decision parks integration work for new orders after this change lands. Existing orders and runs may finish as planned. The owner pauses Hand in for new integration work. New orders use unit or rules tests; they edit existing integration files only when required for typecheck and do not add, repair or run integration tests.

Ordinary merges skip integration. The threshold of 100000 landings postpones periodic full runs and their repair drafts; it does not disable them. The owner can still start `churn full-check <commit>`, which runs every declared check and can open a failing period and draft a repair. A check-changing owner's merge may run full integration once through the existing gate.

Once the backlog clears, the owner restores `fullEveryMerges: 10`, removes the temporary `workerDefault: false`, and restores this block under the integration check:

```yaml
runFiles:
  files: "packages/*/test/integration/**/*.test.ts"
  run: '. "$HOME/.nvm/nvm.sh" && nvm use && node scripts/test-layers.mjs files integration'
```

Remove the parking instructions and comments. After the restoration lands, the owner runs `churn full-check main`.
