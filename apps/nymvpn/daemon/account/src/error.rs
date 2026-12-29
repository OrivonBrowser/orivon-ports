/// What can go wrong, with the code `PROTOCOL.md` gives it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("this is not a valid passphrase")]
    BadPassphrase,
    #[error("Nym did not take this code: it is mistyped, used up or over")]
    BadCode,
    #[error("Nym does not know this account")]
    UnknownAccount,
    #[error("this account is not active")]
    InactiveAccount,
    #[error("this account has no room for another device")]
    DeviceLimit,
    #[error("Nym could not be reached: {0}")]
    Offline(String),
    #[error("not signed in")]
    SignedOut,
    #[error("this account has no active subscription")]
    NoSubscription,
    #[error("the fair use allowance is used up")]
    FairUsage,
    #[error("no ticket is left")]
    NoTickets,
    /// Nothing is asked of Nym before this many seconds have passed.
    #[error("Nym asks to wait {}", minutes(*.0))]
    Wait(u64),
    #[error("{0}")]
    Failed(String),
    /// Nym said no. `said` is its own text, for the log only.
    #[error("Nym refused the request ({status})")]
    Refused { status: u16, said: String },
}

fn minutes(seconds: u64) -> String {
    match seconds.div_ceil(60) {
        0 | 1 => "a minute".into(),
        minutes => format!("{minutes} minutes"),
    }
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Error::BadPassphrase => "bad-passphrase",
            Error::BadCode => "bad-code",
            Error::UnknownAccount => "unknown-account",
            Error::InactiveAccount => "inactive-account",
            Error::DeviceLimit => "device-limit",
            Error::Offline(_) => "offline",
            Error::SignedOut => "signed-out",
            Error::NoSubscription => "no-subscription",
            Error::FairUsage | Error::NoTickets | Error::Wait(_) | Error::Failed(_) | Error::Refused { .. } => "failed",
        }
    }

    /// What Nym said, when it refused.
    pub fn said(&self) -> Option<&str> {
        match self {
            Error::Refused { said, .. } => Some(said),
            _ => None,
        }
    }
}

pub(crate) fn failed(words: impl Into<String>) -> Error {
    Error::Failed(words.into())
}
