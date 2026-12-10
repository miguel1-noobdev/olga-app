# Verify the Christmas campaign

`/` opens the Christmas intro. **Ir a la web** opens `/?web=1`, the unchanged Botánica Esencial landing. The campaign bundles its media in `public/navidad/` and needs no database, authentication or Nginx changes.

## Smoke checks

1. Open `/`. The exit link is visible from the first screen. Scroll to move the video forward and backward; rotate the six-photo gallery manually.
2. Repeat with JavaScript disabled, reduced motion enabled, or the video unavailable. The copy and exit must still work.
3. Follow the exit and reload. The original landing stays open. Check `/api/health`, `/login` and the normal anonymous login redirect from a protected deep link.

Release activation requires operator approval under the [deployment contract](runbook.md#production-deployment-contract). To retire the campaign, prepare and verify a release without the seasonal rewrite, then follow that same approval process.
