//! `/brc20/…` JSON API for BSTY BRC-20 tokens. Amounts are given both as base units
//! (`*_units`) and as decimal strings with the ticker's decimals.

use {super::*, crate::index::brc20};

#[derive(Serialize)]
pub(super) struct TickerJson {
  tick: String,
  display: String,
  decimals: u8,
  max: String,
  limit: String,
  minted: String,
  burned: String,
  max_units: String,
  minted_units: String,
  mints: u64,
  holders: usize,
  progress: f64,
  deploy_inscription: String,
  deploy_height: u32,
  deploy_timestamp: u32,
  deployer: String,
}

#[derive(Serialize)]
pub(super) struct BalanceJson {
  tick: String,
  owner: String,
  available: String,
  transferable: String,
  total: String,
  available_units: String,
  transferable_units: String,
}

#[derive(Deserialize)]
pub(super) struct EventsQuery {
  height: Option<u32>,
  tick: Option<String>,
  limit: Option<usize>,
}

fn ticker_json(ticker: brc20::Ticker, holders: usize) -> TickerJson {
  let d = ticker.decimals;
  #[allow(clippy::cast_precision_loss)]
  let progress = if ticker.max_units() == 0 {
    0.0
  } else {
    ticker.minted_units() as f64 / ticker.max_units() as f64
  };
  TickerJson {
    max: brc20::format_amount(ticker.max_units(), d),
    limit: brc20::format_amount(ticker.limit_units(), d),
    minted: brc20::format_amount(ticker.minted_units(), d),
    burned: brc20::format_amount(ticker.burned_units(), d),
    max_units: ticker.max.clone(),
    minted_units: ticker.minted.clone(),
    tick: ticker.tick,
    display: ticker.display,
    decimals: d,
    mints: ticker.mints,
    holders,
    progress,
    deploy_inscription: ticker.deploy_inscription,
    deploy_height: ticker.deploy_height,
    deploy_timestamp: ticker.deploy_timestamp,
    deployer: ticker.deployer,
  }
}

fn balance_json(tick: String, owner: String, balance: &brc20::Balance, decimals: u8) -> BalanceJson {
  let (a, t) = (balance.available_units(), balance.transferable_units());
  BalanceJson {
    tick,
    owner,
    available: brc20::format_amount(a, decimals),
    transferable: brc20::format_amount(t, decimals),
    total: brc20::format_amount(a + t, decimals),
    available_units: a.to_string(),
    transferable_units: t.to_string(),
  }
}

pub(super) async fn tickers(
  Extension(index): Extension<Arc<Index>>,
) -> ServerResult<Json<Vec<TickerJson>>> {
  task::block_in_place(|| {
    let mut out = Vec::new();
    for ticker in index.brc20_tickers()? {
      let holders = index.brc20_holders(&ticker.tick)?.len();
      out.push(ticker_json(ticker, holders));
    }
    Ok(Json(out))
  })
}

pub(super) async fn ticker(
  Extension(index): Extension<Arc<Index>>,
  Path(tick): Path<String>,
) -> ServerResult<Json<TickerJson>> {
  task::block_in_place(|| {
    let ticker = index
      .brc20_ticker(&tick)?
      .ok_or_not_found(|| format!("brc-20 ticker {tick}"))?;
    let holders = index.brc20_holders(&ticker.tick)?.len();
    Ok(Json(ticker_json(ticker, holders)))
  })
}

pub(super) async fn holders(
  Extension(index): Extension<Arc<Index>>,
  Path(tick): Path<String>,
) -> ServerResult<Json<Vec<BalanceJson>>> {
  task::block_in_place(|| {
    let ticker = index
      .brc20_ticker(&tick)?
      .ok_or_not_found(|| format!("brc-20 ticker {tick}"))?;
    let mut holders: Vec<BalanceJson> = index
      .brc20_holders(&ticker.tick)?
      .into_iter()
      .map(|(owner, balance)| balance_json(ticker.tick.clone(), owner, &balance, ticker.decimals))
      .collect();
    holders.sort_by(|a, b| {
      let total = |x: &BalanceJson| {
        x.available_units.parse::<u128>().unwrap_or(0)
          + x.transferable_units.parse::<u128>().unwrap_or(0)
      };
      total(b).cmp(&total(a))
    });
    Ok(Json(holders))
  })
}

pub(super) async fn address(
  Extension(index): Extension<Arc<Index>>,
  Path(owner): Path<String>,
) -> ServerResult<Json<Vec<BalanceJson>>> {
  task::block_in_place(|| {
    let mut out = Vec::new();
    for (tick, balance) in index.brc20_balances(&owner)? {
      let decimals = index
        .brc20_ticker(&tick)?
        .map(|t| t.decimals)
        .unwrap_or(brc20::DEFAULT_DECIMALS);
      out.push(balance_json(tick, owner.clone(), &balance, decimals));
    }
    Ok(Json(out))
  })
}

pub(super) async fn events(
  Extension(index): Extension<Arc<Index>>,
  Query(query): Query<EventsQuery>,
) -> ServerResult<Json<Vec<brc20::Event>>> {
  task::block_in_place(|| {
    Ok(Json(index.brc20_events(
      query.height,
      query.tick.as_deref(),
      query.limit.unwrap_or(100).min(1000),
    )?))
  })
}

pub(super) async fn transferable(
  Extension(index): Extension<Arc<Index>>,
  Path(DeserializeFromStr(inscription_id)): Path<DeserializeFromStr<InscriptionId>>,
) -> ServerResult<Json<Option<brc20::Transferable>>> {
  task::block_in_place(|| Ok(Json(index.brc20_transferable(inscription_id)?)))
}
