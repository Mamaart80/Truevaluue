#!/usr/bin/env bash
# Collecte séquentielle OddsPortal pour les ligues majeures (saison 2024-2025).
# Reprise automatique par fixtureId + retry par ligue + pause entre ligues.
set -u
cd "$(dirname "$0")/.."

DELAY="${DELAY:-3500}"
MASTER="artifacts/majors.log"
mkdir -p artifacts data/observations

run() {
  local slug="$1" url="$2" out="$3"
  local attempt=0
  while [ $attempt -lt 4 ]; do
    attempt=$((attempt + 1))
    echo "===== $(date -Iseconds) :: $slug :: tentative $attempt/4 =====" | tee -a "$MASTER"
    node scripts/collect-oddsportal.mjs \
      --results-url "$url" --out "$out" --delay "$DELAY" \
      >> "artifacts/${slug}.log" 2>&1
    local rc=$?
    echo "===== $(date -Iseconds) :: $slug :: FIN rc=$rc =====" | tee -a "$MASTER"
    if [ $rc -eq 0 ]; then return 0; fi
    echo "  pause 120 s avant retry" | tee -a "$MASTER"
    sleep 120
  done
  return 1
}

run laliga        "https://www.oddsportal.com/football/spain/laliga-2024-2025/results/"          "data/observations/oddsportal-laliga-2024-2025.json"
sleep 90
run bundesliga    "https://www.oddsportal.com/football/germany/bundesliga-2024-2025/results/"     "data/observations/oddsportal-bundesliga-2024-2025.json"
sleep 90
run seriea        "https://www.oddsportal.com/football/italy/serie-a-2024-2025/results/"          "data/observations/oddsportal-seriea-2024-2025.json"
sleep 90
run ligue1        "https://www.oddsportal.com/football/france/ligue-1-2024-2025/results/"        "data/observations/oddsportal-ligue1-2024-2025.json"
sleep 90
run ucl           "https://www.oddsportal.com/football/europe/champions-league-2024-2025/results/" "data/observations/oddsportal-ucl-2024-2025.json"

echo "===== $(date -Iseconds) :: TOUTES LES LIGUES TERMINEES =====" | tee -a "$MASTER"