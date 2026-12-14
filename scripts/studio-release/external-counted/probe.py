"""Observe the local broker IPC without any provider credential or storage mount."""
from concurrent.futures import ThreadPoolExecutor
import json
import socket
import sys

SOCKET = "/runner/ipc/broker.sock"


def request(**message):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(15)
        client.connect(SOCKET)
        client.sendall(json.dumps(message).encode() + b"\n")
        with client.makefile("rb") as output:
            return json.loads(output.readline(2_000_000))


if __name__ == "__main__":
    mode = sys.argv[1]
    with open("/runner/plan/plan.json") as stream:
        plan = json.load(stream)
    if mode == "closed":
        try:
            request(command="ping")
        except OSError:
            print("GREEN RUNNER_NO_IPC_AFTER_LEDGER_ONLY_RESTORE")
            sys.exit(0)
        raise AssertionError("restored broker exposed IPC")
    if mode == "replay":
        evidence = request(command="inspect")
        stage = evidence["ledger"]["stages"][-1]
        assert stage["phase"] == "complete" and evidence["posts"] == []
        command = dict(command="submit", operation=stage["application_operation"],
                       execution=stage["application_execution"], wire=stage["generation_wire"], reply={})
        with ThreadPoolExecutor(max_workers=8) as pool:
            replies = list(pool.map(lambda _index: request(**command),range(8)))
        assert all("denied" in reply for reply in replies)
        assert request(command="inspect") == evidence
        print("GREEN RUNNER_BROKER_PROCESS_RESTART_CONCURRENT_REPLAY_DENIED")
    command = dict(command="submit", operation="acceptance-connectivity",
                   execution="acceptance-connectivity", wire=json.dumps(plan[0]),
                   reply={"scenario":"synthetic"}, fixture_drop="generation" if mode=="lost" else None)
    if mode == "held":
        evidence = request(command="inspect")
        assert evidence["ledger"]["stages"][0]["phase"] == "uncertain"
        assert evidence["posts"] == [] and "denied" in request(**command)
        assert request(command="inspect") == evidence
        print("GREEN RUNNER_UNCERTAIN_RESERVATION_HELD_AFTER_PROCESS_RESTART")
    if mode in ("lost", "redirect", "tls-name"):
        assert request(**command)=={"uncertain":True}
        before = request(command="inspect")
        expected = {"lost": 2, "redirect": 1, "tls-name": 0}[mode]
        assert len(before["posts"]) == expected and before["ledger"]["stages"][0]["phase"]=="uncertain"
        assert "denied" in request(**command)
        assert request(command="inspect")==before
        print("GREEN RUNNER_"+mode.upper().replace("-","_")+"_HELD_WITH_"+str(expected)+"_OBSERVED_POSTS")
