# 列出指令，不部署
default:
    @just --list

# 本機建置並預演，不上傳
deploy-check: _build
    cd apps/worker && cf deploy --prebuilt --dry-run

# 部署到目前 cf 帳戶的 workers.dev
[confirm("公開部署到 Cloudflare Worker「redline」？這會更新同名服務，並可能產生費用。")]
deploy: _build
    cd apps/worker && cf deploy --prebuilt

_build:
    node --run build:worker
    cd apps/worker && ../../node_modules/.bin/cf-wrangler build
