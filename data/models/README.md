# Predict Engine Models

Trained LSTM artifacts per game.

## Files
- `<gameCode>-model.json` — model topology (committed)
- `<gameCode>-weights.bin` — model weights (gitignored, regenerable)

## Generate
```bash
npm run train:lstm -- ssq    # one game
npm run train:lstm -- --all  # all 8 games in parallel
```
