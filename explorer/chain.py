"""GlobalBoost-Y chain facts and transaction parsing shared by the explorer's indexer and API."""

import functools
import hashlib
import re
import struct

COIN = 100_000_000
HALVING = 240_000
RUNES_HEIGHT = 625_000
MAX_BLOCK_WEIGHT = 4_000_000

# What a transaction does, as bits (a transaction can do several things).
INSCRIPTION, BRC20, RUNE, MESSAGE = 1, 2, 4, 8


def subsidy(height):
    """Block reward in satoshis, without fees."""
    if height == 0:
        return 367 * COIN
    if height < 17_291:
        return 347 * COIN
    n = height // HALVING
    return (50 * COIN) >> n if n < 64 else 0


@functools.lru_cache(maxsize=64)
def issued(height):
    """Coins created through `height`. The genesis coinbase can't be spent, so it isn't counted."""
    total = min(height, 17_290) * 347 * COIN
    h = 17_291
    while h <= height:
        end = min(height, (h // HALVING + 1) * HALVING - 1)
        s = subsidy(h)
        if not s:
            break
        total += (end - h + 1) * s
        h = end + 1
    return total


MAX_SUPPLY = issued(64 * HALVING)

# ---------------------------------------------------------------- addresses


def _rol(x, n):
    return ((x << n) | (x >> (32 - n))) & 0xFFFFFFFF


_R1 = [list(range(16)), [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8], [3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12],
       [1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2], [4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13]]
_R2 = [[5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12], [6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2],
       [15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13], [8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14],
       [12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11]]
_S1 = [[11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8], [7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12],
       [11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5], [11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12],
       [9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6]]
_S2 = [[8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6], [9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11],
       [9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5], [15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8],
       [8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11]]
_K1 = [0, 0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xA953FD4E]
_K2 = [0x50A28BE6, 0x5C4DD124, 0x6D703EF3, 0x7A6D76E9, 0]
_F = [lambda x, y, z: x ^ y ^ z, lambda x, y, z: (x & y) | (~x & z), lambda x, y, z: (x | ~y) ^ z,
      lambda x, y, z: (x & z) | (y & ~z), lambda x, y, z: x ^ (y | ~z)]


def ripemd160(data):
    """OpenSSL 3 often ships without RIPEMD-160, so it's written out here."""
    h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0]
    msg = data + b"\x80" + b"\0" * ((55 - len(data)) % 64) + struct.pack("<Q", len(data) * 8)
    for off in range(0, len(msg), 64):
        x = struct.unpack("<16I", msg[off:off + 64])
        lines = []
        for r, s, k, fs in ((_R1, _S1, _K1, _F), (_R2, _S2, _K2, _F[::-1])):
            a, b, c, d, e = h
            for j in range(5):
                for i in range(16):
                    t = (_rol((a + fs[j](b, c, d) + x[r[j][i]] + k[j]) & 0xFFFFFFFF, s[j][i]) + e) & 0xFFFFFFFF
                    a, e, d, c, b = e, d, _rol(c, 10), b, t
            lines.append((a, b, c, d, e))
        p, q = lines
        h = [(h[(i + 1) % 5] + p[(i + 2) % 5] + q[(i + 3) % 5]) & 0xFFFFFFFF for i in range(5)]
    return struct.pack("<5I", *h)


_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def base58check(payload):
    raw = payload + hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]
    n, out = int.from_bytes(raw, "big"), ""
    while n:
        n, r = divmod(n, 58)
        out = _B58[r] + out
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + out


@functools.lru_cache(maxsize=200_000)
def pubkey_address(pubkey_hex, version=77):
    return base58check(bytes([version]) + ripemd160(hashlib.sha256(bytes.fromhex(pubkey_hex)).digest()))


def script_address(spk):
    """The address of an output script. Early BSTY blocks paid bare public keys; those are
    shown under the address of the same key, as block explorers usually do."""
    a = spk.get("address")
    if a:
        return a
    if spk.get("type") == "pubkey":
        return pubkey_address(spk["hex"][2:-2])
    return None


ADDRESS = re.compile(r"^((gb|gbrt|tgb)1[02-9ac-hj-np-z]{11,87}|[1-9A-HJ-NP-Za-km-z]{25,36})$")
HASH = re.compile(r"^[0-9a-f]{64}$")
INSCRIPTION_ID = re.compile(r"^[0-9a-f]{64}i\d{1,6}$")


def sats(v):
    return int(round(float(v) * COIN))


# ---------------------------------------------------------------- what a transaction does

ENVELOPE = "0063036f7264"  # OP_FALSE OP_IF "ord"
BRC20_JSON = re.compile("22" + "70" + "22(?:20|0a|0d|09)*3a(?:20|0a|0d|09)*22" + "6272632d3230" + "22")  # "p" : "brc-20"


def envelopes(tx):
    return sum(w.count(ENVELOPE) for vin in tx.get("vin", []) for w in vin.get("txinwitness", ()))


def tx_kind(tx, height=None):
    """Bits for inscriptions, BRC-20, runes and messages in one decoded transaction."""
    kind = 0
    for vin in tx.get("vin", []):
        for w in vin.get("txinwitness", ()):
            if ENVELOPE in w:
                kind |= INSCRIPTION
                if BRC20_JSON.search(w):
                    kind |= BRC20
    if "coinbase" in tx["vin"][0]:
        return 0
    for o in tx.get("vout", []):
        h = o["scriptPubKey"].get("hex", "")
        if h.startswith("6a5d") and (height is None or height >= RUNES_HEIGHT):
            kind |= RUNE
        elif h.startswith("6a") and len(h) > 4:
            kind |= MESSAGE
    return kind


def op_return_data(script_hex):
    """The bytes an OP_RETURN output carries (all its data pushes, joined)."""
    raw, i, out = bytes.fromhex(script_hex)[1:], 0, b""
    while i < len(raw):
        op = raw[i]
        i += 1
        if op <= 75:
            n = op
        elif op in (76, 77, 78):
            w = {76: 1, 77: 2, 78: 4}[op]
            n = int.from_bytes(raw[i:i + w], "little")
            i += w
        else:
            continue
        out += raw[i:i + n]
        i += n
    return out


def readable(data):
    """Text for a message, or None when the bytes aren't text. A message cut off in the middle
    of a character still reads."""
    if not data:
        return None
    for cut in range(0, 4):
        try:
            s = data[:len(data) - cut].decode("utf-8") if cut else data.decode("utf-8")
            break
        except UnicodeDecodeError:
            continue
    else:
        return None
    s = s.strip("\0")
    if not s or sum(1 for c in s if not c.isprintable() and c not in "\n\r\t") > 0:
        return None
    return s


# ---------------------------------------------------------------- miners

POOLS = [
    (re.compile(rb"zpool\.ca", re.I), "zpool", "https://zpool.ca/"),
    (re.compile(rb"zergpool", re.I), "zergpool", "https://zergpool.com/"),
    (re.compile(rb"BSTY-POOL", re.I), "BSTY-POOL", None),
    (re.compile(rb"/mph/", re.I), "Mining Pool Hub", None),
    (re.compile(rb"p2pool", re.I), "P2Pool", None),
    (re.compile(rb"prohashing", re.I), "Prohashing", None),
    (re.compile(rb"rplant", re.I), "rplant", None),
    (re.compile(rb"suprnova", re.I), "suprnova", None),
    (re.compile(rb"nicehash", re.I), "NiceHash", None),
]
DOMAIN = re.compile(rb"([a-z0-9][a-z0-9-]{2,30}\.(?:com|net|org|io|ca|pro|xyz|cc|info|eu|top|club|fun|pw|me|us))(?![a-z])", re.I)


def coinbase_text(coinbase_hex):
    raw = bytes.fromhex(coinbase_hex)
    return " ".join(x.decode() for x in re.findall(rb"[\x20-\x7e]{4,}", raw))


def miner_of(coinbase_tx):
    """(name, payout address). The name comes from the pool's signature in the coinbase, else None."""
    pays = [(sats(o["value"]), script_address(o["scriptPubKey"])) for o in coinbase_tx["vout"]]
    pays = [p for p in pays if p[1]]
    addr = max(pays)[1] if pays else None
    raw = bytes.fromhex(coinbase_tx["vin"][0].get("coinbase", ""))
    for rx, name, _ in POOLS:
        if rx.search(raw):
            return name, addr
    m = DOMAIN.search(raw)
    return (m.group(1).decode().lower() if m else None), addr
