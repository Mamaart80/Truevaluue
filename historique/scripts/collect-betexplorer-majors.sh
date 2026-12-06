#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
MASTER="artifacts/be-majors.log"
mkdir -p artifacts data/observations

run() {
  local slug="$1" url="$2" out="$3"
  echo "===== $(date -Iseconds) :: $slug :: DEBUT =====" | tee -a "$MASTER"
  node scripts/collect-season.mjs \
    --season-url "$url" --out "$out" --delay 2500 \
    >> "artifacts/${slug}.be.log" 2>&1
  local rc=$?
  echo "===== $(date -Iseconds) :: $slug :: FIN rc=$rc =====" | tee -a "$MASTER"
}

run bundesliga "https://www.betexplorer.com/football/germany/bundesliga-2024-2025/results/" "data/observations/betexplorer-bundesliga-2024-2025.json"
run seriea     "https://www.betexplorer.com/football/italy/serie-a-2024-2025/results/"     "data/observations/betexplorer-seriea-2024-2025.json"
run ligue1     "https://www.betexplorer.com/football/france/ligue-1-2024-2025/results/"   "data/observations/betexplorer-ligue1-2024-2025.json"
run ucl        "https://www.betexplorer.com/football/europe/champions-league-2024-2025/results/" "data/observations/betexplorer-ucl-2024-2025.json"

echo "===== $(date -Iseconds) :: TOUTES LES LIGUES TERMINEES =====" | tee -a "$MASTER"