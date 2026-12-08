// Frame endpoints. Auth is the frameToken HttpOnly cookie set when the frame
// is paired; pairing itself needs no auth.

export async function getNextFrameItem() {
  let res = await fetch('/frame/getNext');

  // 401: the token is missing or was revoked (unpaired/deleted). The caller
  // starts pairing again.
  if (res.status === 401) {
    throw Object.assign(new Error('Frame is not paired'), { unpaired: true });
  }

  let output = await res.json();

  if (!res.ok) {
    if (res.status === 423) {
      throw { message: output.error?.message || 'Frame is paused' };
    }
    throw new Error(output.error?.message || `Server error: ${res.status}`);
  }

  return output;
}

// Where this browser stands in pairing, without starting anything: {status:
// 'paired'} (it holds a valid token), {status: 'pending'|'approved', code} (a
// request of its own is waiting) or {status: 'none'}. Rejects with an Error when
// the server cannot be reached.
export async function getPairingStatus() {
  const res = await fetch('/frame/pair/status');
  if (!res.ok) {
    throw new Error(`Server error: ${res.status}`);
  }
  return res.json();
}

// Asks to be paired: creates a request and notifies the admins (or resumes this
// browser's pending request, keeping its code). Only called when the person at
// the frame presses "Request access". Resolves {status: 'paired'} when the
// browser already holds a valid token, else {status: 'pending'|'approved',
// code}. Rejects with {busy: true} when the server is not accepting requests
// right now, or with an Error when the server cannot be reached.
export async function requestPairing() {
  const res = await fetch('/frame/pair/request', { method: 'POST' });
  if (res.status === 429) {
    throw Object.assign(new Error('Pairing is busy'), { busy: true });
  }
  if (!res.ok) {
    throw new Error(`Server error: ${res.status}`);
  }
  return res.json();
}

// Exchanges an approved request for the frame token cookie. Resolves true on
// success, false if the request is gone or not approved.
export async function claimPairing() {
  const res = await fetch('/frame/pair/claim', { method: 'POST' });
  return res.ok;
}
