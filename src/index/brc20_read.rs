//! Read side of BSTY BRC-20 state, used by the server's `/brc20` API.

use super::*;

impl Index {
  /// All BRC-20 tickers, in ticker order.
  pub fn brc20_tickers(&self) -> Result<Vec<brc20::Ticker>> {
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_STATE)?;
    let mut tickers = Vec::new();
    for entry in table.range("t:"..)? {
      let (key, value) = entry?;
      if !key.value().starts_with("t:") {
        break;
      }
      tickers.push(serde_json::from_str(value.value())?);
    }
    Ok(tickers)
  }

  pub fn brc20_ticker(&self, tick: &str) -> Result<Option<brc20::Ticker>> {
    let Some(tick) = brc20::normalize_tick(tick) else {
      return Ok(None);
    };
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_STATE)?;
    Ok(match table.get(brc20::ticker_key(&tick).as_str())? {
      Some(value) => Some(serde_json::from_str(value.value())?),
      None => None,
    })
  }

  /// Holders of a ticker with their balances.
  pub fn brc20_holders(&self, tick: &str) -> Result<Vec<(String, brc20::Balance)>> {
    let Some(tick) = brc20::normalize_tick(tick) else {
      return Ok(Vec::new());
    };
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_STATE)?;
    let prefix = brc20::holder_prefix(&tick);
    let mut holders = Vec::new();
    for entry in table.range(prefix.as_str()..)? {
      let (key, _) = entry?;
      let key = key.value();
      if !key.starts_with(&prefix) {
        break;
      }
      let owner = brc20::split_key(key).1.to_string();
      if let Some(balance) = table.get(brc20::balance_key(&owner, &tick).as_str())? {
        holders.push((owner, serde_json::from_str(balance.value())?));
      }
    }
    Ok(holders)
  }

  /// Balances of one owner (an address, or `script:<hex>`), by ticker.
  pub fn brc20_balances(&self, owner: &str) -> Result<Vec<(String, brc20::Balance)>> {
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_STATE)?;
    let prefix = brc20::balance_prefix(owner);
    let mut balances = Vec::new();
    for entry in table.range(prefix.as_str()..)? {
      let (key, value) = entry?;
      let key = key.value();
      if !key.starts_with(&prefix) {
        break;
      }
      balances.push((
        brc20::split_key(key).1.to_string(),
        serde_json::from_str(value.value())?,
      ));
    }
    Ok(balances)
  }

  /// What an unsent transfer inscription carries, if it is one.
  pub fn brc20_transferable(
    &self,
    inscription: InscriptionId,
  ) -> Result<Option<brc20::Transferable>> {
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_STATE)?;
    Ok(
      match table.get(brc20::transferable_key(&inscription.to_string()).as_str())? {
        Some(value) => Some(serde_json::from_str(value.value())?),
        None => None,
      },
    )
  }

  /// BRC-20 events, newest first, optionally only one block's or one ticker's.
  pub fn brc20_events(
    &self,
    height: Option<u32>,
    tick: Option<&str>,
    limit: usize,
  ) -> Result<Vec<brc20::Event>> {
    let rtx = self.database.begin_read()?;
    let table = rtx.open_table(BRC20_EVENTS)?;
    let tick = tick.and_then(brc20::normalize_tick);
    let range = match height {
      Some(height) => (u64::from(height) << 32)..((u64::from(height) + 1) << 32),
      None => 0..u64::MAX,
    };
    let mut events = Vec::new();
    for entry in table.range(range)?.rev() {
      let event: brc20::Event = serde_json::from_str(entry?.1.value())?;
      if tick.as_ref().is_some_and(|tick| *tick != event.tick) {
        continue;
      }
      events.push(event);
      if events.len() >= limit {
        break;
      }
    }
    Ok(events)
  }
}
