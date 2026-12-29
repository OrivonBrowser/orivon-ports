//! What a connection may spend. Each new registration costs tickets, so there are only so many in a round and in an
//! hour, until a tunnel comes up.

use std::collections::VecDeque;

use tokio::time::Instant;

use super::Timings;
use crate::backend::Fail;

/// The code `link` gives a tunnel whose entry did not answer the handshake. It never reaches the page.
pub const ENTRY_SILENT: &str = "entry-silent";

/// Different entries silent one after the other before the network is taken to block UDP.
pub(super) const SILENT_ENTRIES: usize = 2;

pub(super) fn blocked() -> Fail {
    Fail::new("blocked", "This network seems to block NymVPN's connections (UDP). Try another network.")
}

pub(super) fn spent_up() -> Fail {
    let words = "No NymVPN connection came up, so to save your tickets no new gateways are tried for up to an hour. \
                 Try another network, then press Connect.";
    Fail::new("failed", words)
}

/// The registrations of one attempt.
#[derive(Default)]
pub(super) struct Round {
    made: u32,
    /// It runs on the one extra that a person's Connect gets once the hour's budget is used.
    extra: bool,
}

#[derive(Default)]
pub(super) struct Budget {
    /// The registrations since a tunnel last came up, not older than the window.
    spent: VecDeque<(u64, Instant)>,
    last: u64,
    extra_taken: bool,
}

impl Budget {
    fn forget_old(&mut self, timings: &Timings) {
        while self.spent.front().is_some_and(|(_, at)| at.elapsed() >= timings.budget_window) {
            self.spent.pop_front();
        }
    }

    pub(super) fn used_up(&mut self, timings: &Timings) -> bool {
        self.forget_old(timings);
        self.spent.len() >= timings.per_window
    }

    /// Room for one registration, `None` when there is none. The number gives it back if it spent nothing.
    pub(super) fn take(&mut self, timings: &Timings, round: &mut Round, by_person: bool) -> Option<u64> {
        if round.made >= timings.attempts {
            return None;
        }
        if !self.used_up(timings) && !round.extra {
            self.extra_taken = false;
        } else {
            if !by_person || round.made >= timings.connect_extra || (self.extra_taken && !round.extra) {
                return None;
            }
            self.extra_taken = true;
            round.extra = true;
        }
        round.made += 1;
        self.last += 1;
        self.spent.push_back((self.last, Instant::now()));
        Some(self.last)
    }

    pub(super) fn give_back(&mut self, number: u64, round: &mut Round) {
        self.spent.retain(|(n, _)| *n != number);
        round.made = round.made.saturating_sub(1);
        if round.extra && round.made == 0 {
            round.extra = false;
            self.extra_taken = false;
        }
    }

    /// A tunnel came up.
    pub(super) fn reset(&mut self) {
        self.spent.clear();
        self.extra_taken = false;
    }
}
