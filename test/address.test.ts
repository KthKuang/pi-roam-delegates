// The address an owner is told to give an agent.
import assert from "node:assert/strict";
import { it } from "node:test";
import { agentAddress } from "../address.ts";

it("names the host name, this computer without one, and never a relay", () => {
	const local = "http://127.0.0.1:8799/w/pi/settings";
	const relay = "https://relay.example/pi/org/id/w/pi/settings";
	assert.equal(agentAddress("https://pi.example", local), "https://pi.example/x/delegates");
	assert.equal(agentAddress("https://pi.example", relay), "https://pi.example/x/delegates");
	assert.equal(agentAddress(null, local), "http://127.0.0.1:8799/x/delegates");
	assert.equal(agentAddress(null, relay), null);
});
