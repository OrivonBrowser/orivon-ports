//! A thing fetched when it is first needed and then at most once every so often.

use std::{future::Future, sync::Arc, time::Duration};

use tokio::{sync::Mutex, time::Instant};

pub struct Cache<T> {
    lasts: Duration,
    kept: Mutex<Option<(Instant, Arc<T>)>>,
}

impl<T> Cache<T> {
    pub fn new(lasts: Duration) -> Self {
        Self { lasts, kept: Mutex::new(None) }
    }

    /// The kept one, or what `fetch` brings. An old one is better than none when the fetch fails.
    pub async fn get<E>(&self, fetch: impl Future<Output = Result<T, E>>) -> Result<Arc<T>, E> {
        let mut kept = self.kept.lock().await;
        if let Some((at, value)) = kept.as_ref() {
            if at.elapsed() < self.lasts {
                return Ok(value.clone());
            }
        }
        match fetch.await {
            Ok(value) => {
                let value = Arc::new(value);
                *kept = Some((Instant::now(), value.clone()));
                Ok(value)
            }
            Err(error) => kept.as_ref().map(|(_, value)| value.clone()).ok_or(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn it_fetches_once_and_keeps_an_old_one_over_a_failure() {
        let cache = Cache::new(Duration::from_millis(30));
        assert_eq!(*cache.get(async { Ok::<_, ()>(1) }).await.unwrap(), 1);
        assert_eq!(*cache.get(async { Ok::<_, ()>(2) }).await.unwrap(), 1);
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(*cache.get(async { Err(()) }).await.unwrap(), 1);
        assert_eq!(*cache.get(async { Ok::<_, ()>(3) }).await.unwrap(), 3);
        assert!(Cache::<u8>::new(Duration::ZERO).get(async { Err(()) }).await.is_err());
    }
}
