#!/bin/bash
# qwe-run <runId> <timeoutS> — opakowanie jednego polecenia w piaskownicy (wołane przez `docker exec -d`).
# Wszystko, co trzeba wiedzieć o przebiegu, ląduje w plikach w /runs — daemon może paść i wstać, wynik zostaje:
#   <id>.cmd   polecenie (pisze daemon)        <id>.log   stdout + stderr
#   <id>.mark  znacznik startu (mtime)        <id>.pid   pid `timeout` = lider grupy procesów polecenia
#   <id>.exit  kod wyjścia (124 = limit czasu)
id="$1"
t="${2:-60}"
R=/runs
: > "$R/$id.mark"
# timeout sam zakłada grupę procesów i ubija ją całą (TERM, po 5 s KILL) — dzieci polecenia nie zostają
timeout -k 5 "$t" bash "$R/$id.cmd" > "$R/$id.log" 2>&1 < /dev/null &
pid=$!
echo "$pid" > "$R/$id.pid"
wait "$pid"
code=$?
echo "$code" > "$R/$id.exit.tmp" && mv "$R/$id.exit.tmp" "$R/$id.exit"
