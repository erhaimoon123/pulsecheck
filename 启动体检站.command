#!/bin/zsh
cd "$(dirname "$0")" || exit 1

if [[ ! -d node_modules ]]; then
  echo "首次运行，正在安装依赖…"
  npm install --ignore-scripts --no-audit --no-fund || exit 1
fi

(sleep 2; open "http://localhost:3000") &
npm run dev
