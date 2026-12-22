use super::*;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Display, FromStr)]
pub struct Height(pub u32);

impl Height {
  pub fn n(self) -> u32 {
    self.0
  }

  /// BSTY Ordinals: GlobalBoost-Y's genesis block paid 367 BSTY.
  pub const BSTY_GENESIS_SUBSIDY: u64 = 367 * COIN_VALUE;
  /// BSTY Ordinals: blocks 1 through 17,290 paid 347 BSTY.
  pub const BSTY_EARLY_SUBSIDY: u64 = 347 * COIN_VALUE;
  /// BSTY Ordinals: last block that paid the early 347 BSTY reward.
  pub const BSTY_EARLY_LAST_HEIGHT: u32 = 17_290;

  /// Block reward in sats. Matches globalboostd: 367 BSTY at genesis, 347 BSTY up to block
  /// 17,290, 50 BSTY up to block 239,999, then halving every 240,000 blocks.
  pub fn subsidy(self) -> u64 {
    match self.0 {
      0 => Self::BSTY_GENESIS_SUBSIDY,
      1..=Self::BSTY_EARLY_LAST_HEIGHT => Self::BSTY_EARLY_SUBSIDY,
      _ => Epoch::from(self).subsidy(),
    }
  }

  /// First sat of the 50 BSTY era, at block 17,291.
  const fn bsty_fifty_era_starting_sat() -> u64 {
    Self::BSTY_GENESIS_SUBSIDY + Self::BSTY_EARLY_LAST_HEIGHT as u64 * Self::BSTY_EARLY_SUBSIDY
  }

  /// Height of a sat issued in epoch 0, whose rewards are not uniform on BSTY.
  pub fn bsty_epoch_zero_height(sat: Sat) -> Height {
    let n = sat.n();
    if n < Self::BSTY_GENESIS_SUBSIDY {
      Height(0)
    } else if n < Self::bsty_fifty_era_starting_sat() {
      Height(1 + u32::try_from((n - Self::BSTY_GENESIS_SUBSIDY) / Self::BSTY_EARLY_SUBSIDY).unwrap())
    } else {
      Height(
        Self::BSTY_EARLY_LAST_HEIGHT
          + 1
          + u32::try_from((n - Self::bsty_fifty_era_starting_sat()) / Epoch(0).subsidy()).unwrap(),
      )
    }
  }

  pub fn starting_sat(self) -> Sat {
    let epoch = Epoch::from(self);
    if epoch == 0 {
      return Sat(match self.0 {
        0 => 0,
        1..=Self::BSTY_EARLY_LAST_HEIGHT => {
          Self::BSTY_GENESIS_SUBSIDY + u64::from(self.0 - 1) * Self::BSTY_EARLY_SUBSIDY
        }
        _ => {
          Self::bsty_fifty_era_starting_sat()
            + u64::from(self.0 - Self::BSTY_EARLY_LAST_HEIGHT - 1) * Epoch(0).subsidy()
        }
      });
    }
    let epoch_starting_sat = epoch.starting_sat();
    let epoch_starting_height = epoch.starting_height();
    epoch_starting_sat + u64::from(self.n() - epoch_starting_height.n()) * epoch.subsidy()
  }

  pub fn period_offset(self) -> u32 {
    self.0 % DIFFCHANGE_INTERVAL
  }
}

impl Add<u32> for Height {
  type Output = Self;

  fn add(self, other: u32) -> Height {
    Self(self.0 + other)
  }
}

impl Sub<u32> for Height {
  type Output = Self;

  fn sub(self, other: u32) -> Height {
    Self(self.0 - other)
  }
}

impl PartialEq<u32> for Height {
  fn eq(&self, other: &u32) -> bool {
    self.0 == *other
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn bsty_subsidy_schedule() {
    assert_eq!(Height(0).subsidy(), 367 * COIN_VALUE);
    assert_eq!(Height(1).subsidy(), 347 * COIN_VALUE);
    assert_eq!(Height(17_290).subsidy(), 347 * COIN_VALUE);
    assert_eq!(Height(17_291).subsidy(), 50 * COIN_VALUE);
    assert_eq!(Height(239_999).subsidy(), 50 * COIN_VALUE);
    assert_eq!(Height(240_000).subsidy(), 25 * COIN_VALUE);
    assert_eq!(Height(480_000).subsidy(), 1_250_000_000);
    assert_eq!(Height(720_000).subsidy(), 625_000_000);
  }

  #[test]
  fn bsty_starting_sats() {
    assert_eq!(Height(1).starting_sat(), 367 * COIN_VALUE);
    assert_eq!(Height(17_291).starting_sat(), (367 + 17_290 * 347) * COIN_VALUE);
    assert_eq!(Height(240_000).starting_sat(), Epoch(1).starting_sat());
    assert_eq!(Height(480_000).starting_sat(), Epoch(2).starting_sat());
    // Every sat issued through block 613,527, genesis excluded, is globalboostd's
    // `gettxoutsetinfo` total of 24,804,180 BSTY.
    assert_eq!(
      Height(613_528).starting_sat().n() - 367 * COIN_VALUE,
      24_804_180 * COIN_VALUE
    );
    for h in [0, 1, 2, 17_290, 17_291, 17_292, 239_999, 240_000, 613_527] {
      let start = Height(h).starting_sat();
      assert_eq!(start.height(), h);
      assert_eq!(Sat(start.n() + Height(h).subsidy() - 1).height(), h);
      assert!(!start.common());
      assert!(Sat(start.n() + 1).common());
    }
  }

  #[test]
  fn n() {
    assert_eq!(Height(0).n(), 0);
    assert_eq!(Height(1).n(), 1);
  }

  #[test]
  fn add() {
    assert_eq!(Height(0) + 1, 1);
    assert_eq!(Height(1) + 100, 101);
  }

  #[test]
  fn sub() {
    assert_eq!(Height(1) - 1, 0);
    assert_eq!(Height(100) - 50, 50);
  }

  #[test]
  fn eq() {
    assert_eq!(Height(0), 0);
    assert_eq!(Height(100), 100);
  }

  #[test]
  fn from_str() {
    assert_eq!("0".parse::<Height>().unwrap(), 0);
    assert!("foo".parse::<Height>().is_err());
  }

  #[test]
  fn subsidy() {
    assert_eq!(Height(0).subsidy(), 5000000000);
    assert_eq!(Height(1).subsidy(), 5000000000);
    assert_eq!(Height(SUBSIDY_HALVING_INTERVAL - 1).subsidy(), 5000000000);
    assert_eq!(Height(SUBSIDY_HALVING_INTERVAL).subsidy(), 2500000000);
    assert_eq!(Height(SUBSIDY_HALVING_INTERVAL + 1).subsidy(), 2500000000);
  }

  #[test]
  fn starting_sat() {
    assert_eq!(Height(0).starting_sat(), 0);
    assert_eq!(Height(1).starting_sat(), 5000000000);
    assert_eq!(
      Height(SUBSIDY_HALVING_INTERVAL - 1).starting_sat(),
      (u64::from(SUBSIDY_HALVING_INTERVAL) - 1) * 5000000000
    );
    assert_eq!(
      Height(SUBSIDY_HALVING_INTERVAL).starting_sat(),
      u64::from(SUBSIDY_HALVING_INTERVAL) * 5000000000
    );
    assert_eq!(
      Height(SUBSIDY_HALVING_INTERVAL + 1).starting_sat(),
      u64::from(SUBSIDY_HALVING_INTERVAL) * 5000000000 + 2500000000
    );
    assert_eq!(
      Height(u32::MAX).starting_sat(),
      *Epoch::STARTING_SATS.last().unwrap()
    );
  }

  #[test]
  fn period_offset() {
    assert_eq!(Height(0).period_offset(), 0);
    assert_eq!(Height(1).period_offset(), 1);
    assert_eq!(Height(DIFFCHANGE_INTERVAL - 1).period_offset(), 2015);
    assert_eq!(Height(DIFFCHANGE_INTERVAL).period_offset(), 0);
    assert_eq!(Height(DIFFCHANGE_INTERVAL + 1).period_offset(), 1);
  }
}
