# 列出指令，不部署
default:
    @just --list

# 本機建置並預演，不上傳
deploy-check: _build
    cd apps/worker && cf deploy --prebuilt --dry-run

# 部署到目前 cf 帳戶的 workers.dev
[confirm("公開部署到 Cloudflare Worker「redline」？這會更新同名服務，並可能產生費用。 (y/n)")]
deploy: _build
    cd apps/worker && cf deploy --prebuilt

# 撤下整個 Cloudflare Worker，永久刪除雲端房間資料
[confirm("確定要從目前 cf 帳戶刪除 cloudflare.config.ts 指定的 Worker？所有版本和雲端房間資料都會永久刪除。 (y/n)")]
undeploy:
    cd apps/worker && cf workers delete

_build:
    node --run build:worker
    cd apps/worker && ../../node_modules/.bin/cf-wrangler build
