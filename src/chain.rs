use {super::*, clap::ValueEnum};

#[derive(Default, ValueEnum, Copy, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Chain {
  #[default]
  #[value(alias("main"))]
  Mainnet,
  Regtest,
  Signet,
  #[value(alias("test"))]
  Testnet,
  Testnet4,
}

impl Chain {
  pub(crate) fn network(self) -> Network {
    self.into()
  }

  pub(crate) fn bech32_hrp(self) -> KnownHrp {
    match self {
      Self::Mainnet => KnownHrp::Mainnet,
      Self::Regtest => KnownHrp::Regtest,
      Self::Signet | Self::Testnet | Self::Testnet4 => KnownHrp::Testnets,
    }
  }

  pub(crate) fn default_rpc_port(self) -> u16 {
    match self {
      // BSTY Ordinals: globalboostd mainnet RPC port.
      Self::Mainnet => 8225,
      Self::Regtest => 18443,
      Self::Signet => 38332,
      Self::Testnet => 18332,
      Self::Testnet4 => 48332,
    }
  }

  pub(crate) fn inscription_content_size_limit(self) -> Option<usize> {
    match self {
      Self::Mainnet | Self::Regtest => None,
      Self::Testnet | Self::Testnet4 | Self::Signet => Some(1024),
    }
  }

  pub(crate) fn first_inscription_height(self) -> u32 {
    match self {
      // BSTY Ordinals: Taproot activated on BSTY at block 447,552; the first ordinal
      // envelope on chain is at block 465,226.
      Self::Mainnet => 465_000,
      Self::Regtest => 0,
      Self::Signet => 112402,
      Self::Testnet => 2413343,
      Self::Testnet4 => 0,
    }
  }

  pub(crate) fn first_rune_height(self) -> u32 {
    Rune::first_rune_height(self.into())
  }

  pub(crate) fn jubilee_height(self) -> u32 {
    match self {
      // BSTY Ordinals: no cursed era. Every BSTY inscription gets a positive number.
      Self::Mainnet => 465_000,
      Self::Regtest => 110,
      Self::Signet => 175392,
      Self::Testnet => 2544192,
      Self::Testnet4 => 0,
    }
  }

  pub(crate) fn subsidy_halving_interval(self) -> u32 {
    match self {
      Self::Mainnet | Self::Signet | Self::Testnet | Self::Testnet4 => SUBSIDY_HALVING_INTERVAL,
      Self::Regtest => 150,
    }
  }

  pub(crate) fn subsidy(self, height: Height) -> u64 {
    match self {
      // BSTY Ordinals: GlobalBoost-Y's early schedule (367, 347, then 50 BSTY) lives in
      // `Height::subsidy`.
      Self::Mainnet => height.subsidy(),
      _ => Epoch(height.n() / self.subsidy_halving_interval()).subsidy(),
    }
  }

  pub(crate) fn genesis_block(self) -> Block {
    bitcoin::blockdata::constants::genesis_block(self.network())
  }

  pub(crate) fn genesis_coinbase_outpoint(self) -> OutPoint {
    OutPoint {
      txid: self.genesis_block().coinbase().unwrap().compute_txid(),
      vout: 0,
    }
  }

  pub(crate) fn address_from_script(self, script: &Script) -> Result<Address, SnafuError> {
    Address::from_script(script, self.network()).snafu_context(error::AddressConversion)
  }

  pub(crate) fn join_with_data_dir(self, data_dir: impl AsRef<Path>) -> PathBuf {
    match self {
      Self::Mainnet => data_dir.as_ref().to_owned(),
      Self::Regtest => data_dir.as_ref().join("regtest"),
      Self::Signet => data_dir.as_ref().join("signet"),
      Self::Testnet => data_dir.as_ref().join("testnet3"),
      Self::Testnet4 => data_dir.as_ref().join("testnet4"),
    }
  }
}

impl From<Chain> for Network {
  fn from(chain: Chain) -> Network {
    match chain {
      Chain::Mainnet => Network::Bitcoin,
      Chain::Regtest => Network::Regtest,
      Chain::Signet => Network::Signet,
      Chain::Testnet => Network::Testnet,
      Chain::Testnet4 => Network::Testnet4,
    }
  }
}

impl Display for Chain {
  fn fmt(&self, f: &mut Formatter) -> fmt::Result {
    write!(
      f,
      "{}",
      match self {
        Self::Mainnet => "mainnet",
        Self::Regtest => "regtest",
        Self::Signet => "signet",
        Self::Testnet => "testnet",
        Self::Testnet4 => "testnet4",
      }
    )
  }
}

impl FromStr for Chain {
  type Err = SnafuError;

  fn from_str(s: &str) -> Result<Self, Self::Err> {
    match s {
      "mainnet" => Ok(Self::Mainnet),
      "regtest" => Ok(Self::Regtest),
      "signet" => Ok(Self::Signet),
      "testnet" => Ok(Self::Testnet),
      "testnet4" => Ok(Self::Testnet4),
      _ => Err(SnafuError::InvalidChain {
        chain: s.to_string(),
      }),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn from_str() {
    assert_eq!("mainnet".parse::<Chain>().unwrap(), Chain::Mainnet);
    assert_eq!("regtest".parse::<Chain>().unwrap(), Chain::Regtest);
    assert_eq!("signet".parse::<Chain>().unwrap(), Chain::Signet);
    assert_eq!("testnet".parse::<Chain>().unwrap(), Chain::Testnet);
    assert_eq!("testnet4".parse::<Chain>().unwrap(), Chain::Testnet4);
    assert_eq!(
      "foo".parse::<Chain>().unwrap_err().to_string(),
      "Invalid chain `foo`"
    );
  }
}

#[cfg(test)]
mod bsty_tests {
  use super::*;

  #[test]
  fn bsty_genesis_block() {
    assert_eq!(
      Chain::Mainnet.genesis_block().block_hash().to_string(),
      "2e28050194ad73f2405394d2f081361a23c2df8904ec7f026a018bbe148d5adf"
    );
    assert_eq!(
      bitcoin::blockdata::constants::ChainHash::using_genesis_block_const(Network::Bitcoin),
      bitcoin::blockdata::constants::ChainHash::from_genesis_block_hash(
        Chain::Mainnet.genesis_block().block_hash()
      )
    );
  }

  #[test]
  fn bsty_addresses() {
    // Addresses and scripts produced by globalboostd 25.x.
    for (address, script) in [
      (
        "XzjywvUF8tS92tbt6pQreszSLkV4nHRAay",
        "76a91407db0a6e556a4108b76b9eb8656571d5377be78988ac",
      ),
      (
        "xzAZHDgwMLKa4yYkYdeQXoWLkeo6uk9WwJ",
        "a91422ef1bf8b0d332f2d8f8a2f8eb8a7c7c90a775b287",
      ),
      (
        "gb1q8ss94klwycwmcsxp5fq7wgqjtdt4mcggjys4xx",
        "00143c205adbee261dbc40c1a241e720125b575de108",
      ),
      (
        "gb1px56s76spvn0h0aq0su2l35v2akpwfzhn4xeh620j2dtvses07ugqnwuxwc",
        "512035350f6a0164df77f40f8715f8d18aed82e48af3a9b37d29f25356c8660ff710",
      ),
    ] {
      let script = ScriptBuf::from_hex(script).unwrap();
      assert_eq!(
        Chain::Mainnet.address_from_script(&script).unwrap().to_string(),
        address
      );
      let parsed = address
        .parse::<Address<NetworkUnchecked>>()
        .unwrap()
        .require_network(Network::Bitcoin)
        .unwrap();
      assert_eq!(parsed.script_pubkey(), script);
    }
  }

  #[test]
  fn bsty_mainnet_parameters() {
    assert_eq!(Chain::Mainnet.default_rpc_port(), 8225);
    assert_eq!(Chain::Mainnet.first_inscription_height(), 465_000);
    assert_eq!(Chain::Mainnet.first_rune_height(), 625_000);
    assert_eq!(Chain::Mainnet.subsidy(Height(0)), 367 * ordinals::COIN_VALUE);
    assert_eq!(Chain::Mainnet.subsidy(Height(240_000)), 25 * ordinals::COIN_VALUE);
  }
}
