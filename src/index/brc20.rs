//! BSTY BRC-20: fungible tokens written as JSON inscriptions on GlobalBoost-Y.
//!
//! The rules follow the Bitcoin BRC-20 standard (deploy, mint, transfer) with two changes
//! that keep tokens already deployed on BSTY valid:
//!
//! * Tickers are 1 to 4 bytes after lower-casing (BSTY's first token, `bst`, has 3).
//! * A deploy may give the maximum supply as `amt` when `max` is absent, as `bst` and
//!   `nft` did in 2024.
//!
//! Everything else is standard: values are strings, the first deploy of a ticker wins, a
//! mint above `lim` is invalid, the last mint is cut to the remaining supply, a transfer
//! inscription locks the amount when it is inscribed and moves it on its first transfer,
//! and a transfer inscription spent as a fee returns the amount to its owner.
//!
//! The state machine runs against [`Store`], so it can be tested without a database.

use {
  super::*,
  serde::{Deserialize, Serialize},
};

/// Largest supply a ticker may declare, in whole tokens (the BRC-20 limit).
pub const MAX_WHOLE_TOKENS: u128 = 18_446_744_073_709_551_615;
/// Decimals a ticker gets when its deploy has no `dec`.
pub const DEFAULT_DECIMALS: u8 = 18;
const SEP: char = '\u{0}';

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Operation {
  Deploy {
    tick: String,
    max: String,
    lim: Option<String>,
    dec: Option<String>,
  },
  Mint {
    tick: String,
    amt: String,
  },
  Transfer {
    tick: String,
    amt: String,
  },
}

impl Operation {
  /// Reads a BRC-20 operation from an inscription, or `None` if it is not one.
  pub fn from_inscription(inscription: &Inscription) -> Option<Self> {
    if inscription.content_encoding.is_some() {
      return None;
    }
    let content_type = inscription.content_type()?.trim().to_ascii_lowercase();
    if !(content_type.starts_with("text/plain") || content_type.starts_with("application/json")) {
      return None;
    }
    Self::from_body(inscription.body()?)
  }

  pub fn from_body(body: &[u8]) -> Option<Self> {
    let text = std::str::from_utf8(body).ok()?;
    let value: serde_json::Value = serde_json::from_str(text.trim()).ok()?;
    let object = value.as_object()?;
    let field = |name: &str| -> Option<Option<String>> {
      match object.get(name) {
        None => Some(None),
        Some(serde_json::Value::String(s)) => Some(Some(s.clone())),
        Some(_) => None,
      }
    };

    if field("p")?? != "brc-20" {
      return None;
    }
    let tick = field("tick")??;
    normalize_tick(&tick)?;

    match field("op")??.as_str() {
      "deploy" => Some(Self::Deploy {
        tick,
        max: match field("max")? {
          Some(max) => max,
          None => field("amt")??,
        },
        lim: field("lim")?,
        dec: field("dec")?,
      }),
      "mint" => Some(Self::Mint {
        tick,
        amt: field("amt")??,
      }),
      "transfer" => Some(Self::Transfer {
        tick,
        amt: field("amt")??,
      }),
      _ => None,
    }
  }

  pub fn tick(&self) -> &str {
    match self {
      Self::Deploy { tick, .. } | Self::Mint { tick, .. } | Self::Transfer { tick, .. } => tick,
    }
  }
}

/// Lower-cases a ticker and checks its length: 1 to 4 bytes, no surrounding spaces.
pub fn normalize_tick(tick: &str) -> Option<String> {
  let lower = tick.to_lowercase();
  if lower.is_empty() || lower.len() > 4 || lower.trim() != lower {
    return None;
  }
  Some(lower)
}

/// Parses a decimal string such as `"20000"` or `"1.5"` into base units with `dec` decimals.
pub fn parse_amount(s: &str, dec: u8) -> Option<u128> {
  let (whole, frac) = match s.split_once('.') {
    Some((whole, frac)) => (whole, frac),
    None => (s, ""),
  };
  if whole.is_empty()
    || !whole.bytes().all(|b| b.is_ascii_digit())
    || !frac.bytes().all(|b| b.is_ascii_digit())
    || (s.contains('.') && frac.is_empty())
    || frac.len() > usize::from(dec)
  {
    return None;
  }
  let whole = whole.trim_start_matches('0');
  if whole.len() > 20 {
    return None;
  }
  let whole: u128 = if whole.is_empty() { 0 } else { whole.parse().ok()? };
  if whole > MAX_WHOLE_TOKENS {
    return None;
  }
  let scale = 10u128.pow(u32::from(dec));
  let mut frac_units: u128 = 0;
  for (i, b) in frac.bytes().enumerate() {
    frac_units += u128::from(b - b'0') * 10u128.pow(u32::from(dec) - 1 - u32::try_from(i).ok()?);
  }
  whole.checked_mul(scale)?.checked_add(frac_units)
}

/// Formats base units as a decimal string with `dec` decimals, trailing zeros removed.
pub fn format_amount(units: u128, dec: u8) -> String {
  let scale = 10u128.pow(u32::from(dec));
  let whole = units / scale;
  let frac = units % scale;
  if frac == 0 {
    return whole.to_string();
  }
  let frac = format!("{frac:0width$}", width = usize::from(dec));
  format!("{whole}.{}", frac.trim_end_matches('0'))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ticker {
  /// Lower-cased ticker, used as the key.
  pub tick: String,
  /// Ticker as written in the deploy.
  pub display: String,
  pub decimals: u8,
  /// Amounts below are base units (whole tokens × 10^decimals), as decimal strings.
  pub max: String,
  pub limit: String,
  pub minted: String,
  pub burned: String,
  pub mints: u64,
  pub deploy_inscription: String,
  pub deploy_height: u32,
  pub deploy_timestamp: u32,
  pub deployer: String,
}

impl Ticker {
  fn get(&self, field: &str) -> u128 {
    match field {
      "max" => &self.max,
      "limit" => &self.limit,
      "minted" => &self.minted,
      _ => &self.burned,
    }
    .parse()
    .unwrap_or(0)
  }
  pub fn max_units(&self) -> u128 {
    self.get("max")
  }
  pub fn limit_units(&self) -> u128 {
    self.get("limit")
  }
  pub fn minted_units(&self) -> u128 {
    self.get("minted")
  }
  pub fn burned_units(&self) -> u128 {
    self.get("burned")
  }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Balance {
  pub available: String,
  pub transferable: String,
}

impl Balance {
  pub fn available_units(&self) -> u128 {
    self.available.parse().unwrap_or(0)
  }
  pub fn transferable_units(&self) -> u128 {
    self.transferable.parse().unwrap_or(0)
  }
  fn new(available: u128, transferable: u128) -> Self {
    Self {
      available: available.to_string(),
      transferable: transferable.to_string(),
    }
  }
}

/// A transfer inscription that has been inscribed but not yet sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Transferable {
  pub tick: String,
  pub amount: String,
  pub owner: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
  pub height: u32,
  pub inscription: String,
  /// `deploy`, `mint`, `inscribe-transfer`, `transfer`, `burn` or `return` (a transfer
  /// inscription spent as a fee).
  pub kind: String,
  pub tick: String,
  /// Base units.
  pub amount: String,
  pub from: Option<String>,
  pub to: Option<String>,
}

/// Key-value storage for BRC-20 state.
pub trait Store {
  fn get(&self, key: &str) -> Result<Option<String>>;
  fn put(&mut self, key: &str, value: &str) -> Result;
  fn delete(&mut self, key: &str) -> Result;
  fn event(&mut self, event: &Event) -> Result;
}

pub fn ticker_key(tick: &str) -> String {
  format!("t:{tick}")
}
pub fn balance_key(owner: &str, tick: &str) -> String {
  format!("a:{owner}{SEP}{tick}")
}
pub fn balance_prefix(owner: &str) -> String {
  format!("a:{owner}{SEP}")
}
pub fn holder_key(tick: &str, owner: &str) -> String {
  format!("h:{tick}{SEP}{owner}")
}
pub fn holder_prefix(tick: &str) -> String {
  format!("h:{tick}{SEP}")
}
pub fn transferable_key(inscription: &str) -> String {
  format!("x:{inscription}")
}
pub fn split_key(key: &str) -> (&str, &str) {
  let rest = &key[2..];
  rest.split_once(SEP).unwrap_or((rest, ""))
}

fn load<T: for<'de> Deserialize<'de>>(store: &impl Store, key: &str) -> Result<Option<T>> {
  Ok(match store.get(key)? {
    Some(json) => Some(serde_json::from_str(&json)?),
    None => None,
  })
}

fn save<T: Serialize>(store: &mut impl Store, key: &str, value: &T) -> Result {
  store.put(key, &serde_json::to_string(value)?)
}

/// Applies BRC-20 operations to a [`Store`].
pub struct Brc20<'a, S: Store> {
  pub store: &'a mut S,
  pub height: u32,
  pub timestamp: u32,
}

impl<S: Store> Brc20<'_, S> {
  fn balance(&self, owner: &str, tick: &str) -> Result<Balance> {
    Ok(load(&*self.store, &balance_key(owner, tick))?.unwrap_or_default())
  }

  fn set_balance(&mut self, owner: &str, tick: &str, balance: &Balance) -> Result {
    if balance.available_units() == 0 && balance.transferable_units() == 0 {
      self.store.delete(&balance_key(owner, tick))?;
      self.store.delete(&holder_key(tick, owner))?;
    } else {
      save(self.store, &balance_key(owner, tick), balance)?;
      self.store.put(&holder_key(tick, owner), "")?;
    }
    Ok(())
  }

  fn event(
    &mut self,
    inscription: &str,
    kind: &str,
    tick: &str,
    amount: u128,
    from: Option<&str>,
    to: Option<&str>,
  ) -> Result {
    self.store.event(&Event {
      height: self.height,
      inscription: inscription.into(),
      kind: kind.into(),
      tick: tick.into(),
      amount: amount.to_string(),
      from: from.map(str::to_string),
      to: to.map(str::to_string),
    })
  }

  /// A new BRC-20 inscription landed in an output owned by `owner`.
  /// Returns whether the operation was valid.
  pub fn inscribe(&mut self, inscription: &str, owner: &str, op: &Operation) -> Result<bool> {
    let Some(tick) = normalize_tick(op.tick()) else {
      return Ok(false);
    };

    match op {
      Operation::Deploy { max, lim, dec, .. } => {
        if self.store.get(&ticker_key(&tick))?.is_some() {
          return Ok(false);
        }
        let decimals = match dec {
          None => DEFAULT_DECIMALS,
          Some(dec) => match dec.parse::<u8>() {
            Ok(value) if value <= 18 && !dec.is_empty() && dec.bytes().all(|b| b.is_ascii_digit()) => {
              value
            }
            _ => return Ok(false),
          },
        };
        let Some(max_units) = parse_amount(max, decimals).filter(|&max| max > 0) else {
          return Ok(false);
        };
        let limit_units = match lim {
          None => max_units,
          Some(lim) => match parse_amount(lim, decimals).filter(|&lim| lim > 0) {
            Some(lim) => lim,
            None => return Ok(false),
          },
        };
        let ticker = Ticker {
          tick: tick.clone(),
          display: op.tick().into(),
          decimals,
          max: max_units.to_string(),
          limit: limit_units.to_string(),
          minted: "0".into(),
          burned: "0".into(),
          mints: 0,
          deploy_inscription: inscription.into(),
          deploy_height: self.height,
          deploy_timestamp: self.timestamp,
          deployer: owner.into(),
        };
        save(self.store, &ticker_key(&tick), &ticker)?;
        self.event(inscription, "deploy", &tick, max_units, None, Some(owner))?;
        Ok(true)
      }
      Operation::Mint { amt, .. } => {
        let Some(mut ticker) = load::<Ticker>(&*self.store, &ticker_key(&tick))? else {
          return Ok(false);
        };
        let Some(amount) = parse_amount(amt, ticker.decimals).filter(|&amount| amount > 0) else {
          return Ok(false);
        };
        if amount > ticker.limit_units() {
          return Ok(false);
        }
        let remaining = ticker.max_units() - ticker.minted_units();
        let amount = amount.min(remaining);
        if amount == 0 {
          return Ok(false);
        }
        ticker.minted = (ticker.minted_units() + amount).to_string();
        ticker.mints += 1;
        save(self.store, &ticker_key(&tick), &ticker)?;
        let balance = self.balance(owner, &tick)?;
        self.set_balance(
          owner,
          &tick,
          &Balance::new(balance.available_units() + amount, balance.transferable_units()),
        )?;
        self.event(inscription, "mint", &tick, amount, None, Some(owner))?;
        Ok(true)
      }
      Operation::Transfer { amt, .. } => {
        let Some(ticker) = load::<Ticker>(&*self.store, &ticker_key(&tick))? else {
          return Ok(false);
        };
        let Some(amount) = parse_amount(amt, ticker.decimals).filter(|&amount| amount > 0) else {
          return Ok(false);
        };
        let balance = self.balance(owner, &tick)?;
        if balance.available_units() < amount {
          return Ok(false);
        }
        self.set_balance(
          owner,
          &tick,
          &Balance::new(
            balance.available_units() - amount,
            balance.transferable_units() + amount,
          ),
        )?;
        save(
          self.store,
          &transferable_key(inscription),
          &Transferable {
            tick: tick.clone(),
            amount: amount.to_string(),
            owner: owner.into(),
          },
        )?;
        self.event(inscription, "inscribe-transfer", &tick, amount, Some(owner), None)?;
        Ok(true)
      }
    }
  }

  /// An existing inscription moved. `to` is the new owner, or `None` when it went to an
  /// OP_RETURN output (burned). Only the first move of a transfer inscription counts.
  pub fn transfer(&mut self, inscription: &str, to: Option<&str>) -> Result {
    let Some(pending) = load::<Transferable>(&*self.store, &transferable_key(inscription))? else {
      return Ok(());
    };
    self.store.delete(&transferable_key(inscription))?;
    let amount: u128 = pending.amount.parse()?;
    let from = self.balance(&pending.owner, &pending.tick)?;
    self.set_balance(
      &pending.owner,
      &pending.tick,
      &Balance::new(
        from.available_units(),
        from.transferable_units().saturating_sub(amount),
      ),
    )?;
    match to {
      Some(to) => {
        let balance = self.balance(to, &pending.tick)?;
        self.set_balance(
          to,
          &pending.tick,
          &Balance::new(balance.available_units() + amount, balance.transferable_units()),
        )?;
        self.event(inscription, "transfer", &pending.tick, amount, Some(&pending.owner), Some(to))?;
      }
      None => {
        if let Some(mut ticker) = load::<Ticker>(&*self.store, &ticker_key(&pending.tick))? {
          ticker.burned = (ticker.burned_units() + amount).to_string();
          save(self.store, &ticker_key(&pending.tick), &ticker)?;
        }
        self.event(inscription, "burn", &pending.tick, amount, Some(&pending.owner), None)?;
      }
    }
    Ok(())
  }

  /// A transfer inscription was spent as a fee: the amount goes back to its owner.
  pub fn spent_as_fee(&mut self, inscription: &str) -> Result {
    let Some(pending) = load::<Transferable>(&*self.store, &transferable_key(inscription))? else {
      return Ok(());
    };
    self.store.delete(&transferable_key(inscription))?;
    let amount: u128 = pending.amount.parse()?;
    let balance = self.balance(&pending.owner, &pending.tick)?;
    self.set_balance(
      &pending.owner,
      &pending.tick,
      &Balance::new(
        balance.available_units() + amount,
        balance.transferable_units().saturating_sub(amount),
      ),
    )?;
    self.event(inscription, "return", &pending.tick, amount, None, Some(&pending.owner))?;
    Ok(())
  }
}

/// Owner string for an output script: its address, or `script:<hex>` when it has none.
pub fn owner(chain: Chain, script: &Script) -> String {
  match chain.address_from_script(script) {
    Ok(address) => address.to_string(),
    Err(_) => format!("script:{}", script.to_hex_string()),
  }
}

/// [`Store`] over the redb tables the indexer writes.
pub struct TableStore<'a, 'tx> {
  pub state: &'a mut Table<'tx, &'static str, &'static str>,
  pub events: &'a mut Table<'tx, u64, &'static str>,
  pub height: u32,
  pub next_event: &'a mut u32,
}

impl Store for TableStore<'_, '_> {
  fn get(&self, key: &str) -> Result<Option<String>> {
    Ok(self.state.get(key)?.map(|v| v.value().to_string()))
  }
  fn put(&mut self, key: &str, value: &str) -> Result {
    self.state.insert(key, value)?;
    Ok(())
  }
  fn delete(&mut self, key: &str) -> Result {
    self.state.remove(key)?;
    Ok(())
  }
  fn event(&mut self, event: &Event) -> Result {
    let key = (u64::from(self.height) << 32) | u64::from(*self.next_event);
    *self.next_event += 1;
    self.events.insert(key, serde_json::to_string(event)?.as_str())?;
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[derive(Default)]
  struct MemoryStore {
    state: BTreeMap<String, String>,
    events: Vec<Event>,
  }

  impl Store for MemoryStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
      Ok(self.state.get(key).cloned())
    }
    fn put(&mut self, key: &str, value: &str) -> Result {
      self.state.insert(key.into(), value.into());
      Ok(())
    }
    fn delete(&mut self, key: &str) -> Result {
      self.state.remove(key);
      Ok(())
    }
    fn event(&mut self, event: &Event) -> Result {
      self.events.push(event.clone());
      Ok(())
    }
  }

  fn op(json: &str) -> Operation {
    Operation::from_body(json.as_bytes()).unwrap()
  }

  fn balance(store: &MemoryStore, owner: &str, tick: &str) -> (u128, u128) {
    let b: Balance = load(store, &balance_key(owner, tick)).unwrap().unwrap_or_default();
    (b.available_units(), b.transferable_units())
  }

  fn ticker(store: &MemoryStore, tick: &str) -> Ticker {
    load(store, &ticker_key(tick)).unwrap().unwrap()
  }

  #[test]
  fn parses_bsty_legacy_deploy() {
    assert_eq!(
      op(r#"{"p":"brc-20","op":"deploy","tick":"bst","amt":"24000000","lim":"200000"}"#),
      Operation::Deploy {
        tick: "bst".into(),
        max: "24000000".into(),
        lim: Some("200000".into()),
        dec: None,
      }
    );
  }

  #[test]
  fn rejects_bad_operations() {
    for json in [
      r#"{"p":"brc-20","op":"mint","tick":"bst","amt":20000}"#,
      r#"{"p":"brc20","op":"mint","tick":"bst","amt":"1"}"#,
      r#"{"p":"brc-20","op":"mint","tick":"toolong","amt":"1"}"#,
      r#"{"p":"brc-20","op":"mint","tick":"","amt":"1"}"#,
      r#"{"p":"brc-20","op":"burn","tick":"bst","amt":"1"}"#,
      r#"["p","brc-20"]"#,
      "not json",
    ] {
      assert_eq!(Operation::from_body(json.as_bytes()), None, "{json}");
    }
  }

  #[test]
  fn amounts() {
    assert_eq!(parse_amount("20000", 18), Some(20000 * 10u128.pow(18)));
    assert_eq!(parse_amount("1.5", 2), Some(150));
    assert_eq!(parse_amount("007", 0), Some(7));
    assert_eq!(parse_amount("1.", 2), None);
    assert_eq!(parse_amount(".5", 2), None);
    assert_eq!(parse_amount("1.555", 2), None);
    assert_eq!(parse_amount("-1", 2), None);
    assert_eq!(parse_amount("1e5", 2), None);
    assert_eq!(parse_amount("18446744073709551615", 18).is_some(), true);
    assert_eq!(parse_amount("18446744073709551616", 18), None);
    assert_eq!(format_amount(150, 2), "1.5");
    assert_eq!(format_amount(20000 * 10u128.pow(18), 18), "20000");
  }

  #[test]
  fn bst_history() {
    let mut store = MemoryStore::default();
    let mut brc = Brc20 {
      store: &mut store,
      height: 472_995,
      timestamp: 0,
    };
    // A mint before the deploy is invalid.
    assert!(!brc.inscribe("m0", "Yalice", &op(r#"{"p":"brc-20","op":"mint","tick":"bst","amt":"20000"}"#)).unwrap());
    assert!(brc
      .inscribe(
        "d",
        "Ydeployer",
        &op(r#"{"p":"brc-20","op":"deploy","tick":"bst","amt":"24000000","lim":"200000"}"#)
      )
      .unwrap());
    // The first deploy wins.
    assert!(!brc
      .inscribe("d2", "Ybob", &op(r#"{"p":"brc-20","op":"deploy","tick":"BST","max":"1","lim":"1"}"#))
      .unwrap());
    for i in 0..492 {
      assert!(brc
        .inscribe(&format!("m{}", i + 1), "Yalice", &op(r#"{"p":"brc-20","op":"mint","tick":"bst","amt":"20000"}"#))
        .unwrap());
    }
    // Above the limit is invalid.
    assert!(!brc
      .inscribe("big", "Yalice", &op(r#"{"p":"brc-20","op":"mint","tick":"bst","amt":"200001"}"#))
      .unwrap());
    let t = ticker(&store, "bst");
    assert_eq!(t.minted_units(), 9_840_000 * 10u128.pow(18));
    assert_eq!(t.mints, 492);
    assert_eq!(balance(&store, "Yalice", "bst"), (9_840_000 * 10u128.pow(18), 0));
  }

  #[test]
  fn last_mint_is_capped() {
    let mut store = MemoryStore::default();
    let mut brc = Brc20 { store: &mut store, height: 1, timestamp: 0 };
    brc.inscribe("d", "Ya", &op(r#"{"p":"brc-20","op":"deploy","tick":"nft","amt":"10000","lim":"50","dec":"0"}"#)).unwrap();
    for i in 0..199 {
      assert!(brc.inscribe(&format!("m{i}"), "Ya", &op(r#"{"p":"brc-20","op":"mint","tick":"nft","amt":"50"}"#)).unwrap());
    }
    assert!(brc.inscribe("m199", "Yb", &op(r#"{"p":"brc-20","op":"mint","tick":"nft","amt":"50"}"#)).unwrap());
    assert!(!brc.inscribe("m200", "Yb", &op(r#"{"p":"brc-20","op":"mint","tick":"nft","amt":"1"}"#)).unwrap());
    assert_eq!(ticker(&store, "nft").minted_units(), 10_000);
  }

  #[test]
  fn transfer_flow() {
    let mut store = MemoryStore::default();
    let mut brc = Brc20 { store: &mut store, height: 1, timestamp: 0 };
    brc.inscribe("d", "Ya", &op(r#"{"p":"brc-20","op":"deploy","tick":"gm","max":"1000","dec":"0"}"#)).unwrap();
    brc.inscribe("m", "Ya", &op(r#"{"p":"brc-20","op":"mint","tick":"GM","amt":"100"}"#)).unwrap();
    // Not enough available balance.
    assert!(!brc.inscribe("t0", "Ya", &op(r#"{"p":"brc-20","op":"transfer","tick":"gm","amt":"101"}"#)).unwrap());
    assert!(brc.inscribe("t1", "Ya", &op(r#"{"p":"brc-20","op":"transfer","tick":"gm","amt":"40"}"#)).unwrap());
    assert!(brc.inscribe("t2", "Ya", &op(r#"{"p":"brc-20","op":"transfer","tick":"gm","amt":"10"}"#)).unwrap());
    assert!(brc.inscribe("t3", "Ya", &op(r#"{"p":"brc-20","op":"transfer","tick":"gm","amt":"5"}"#)).unwrap());
    assert_eq!(balance(brc.store, "Ya", "gm"), (45, 55));
    brc.transfer("t1", Some("Yb")).unwrap();
    // Only the first move counts.
    brc.transfer("t1", Some("Yc")).unwrap();
    brc.spent_as_fee("t2").unwrap();
    brc.transfer("t3", None).unwrap();
    assert_eq!(balance(&store, "Ya", "gm"), (55, 0));
    assert_eq!(balance(&store, "Yb", "gm"), (40, 0));
    assert_eq!(balance(&store, "Yc", "gm"), (0, 0));
    assert_eq!(ticker(&store, "gm").burned_units(), 5);
    assert!(store.state.get(&holder_key("gm", "Yc")).is_none());
    assert!(store.state.get(&holder_key("gm", "Yb")).is_some());
  }
}
