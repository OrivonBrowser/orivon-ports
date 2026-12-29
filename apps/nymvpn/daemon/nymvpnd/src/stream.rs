//! One stream: the client's connection and the tunnel's, joined until both directions ended or the tunnel went.
//! Once the client has ended its side, the stream lasts only as long as the server goes on sending: a stream that
//! nobody will close would hold its buffers for ever.

use std::{io, time::Duration};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::watch,
};

use crate::backend::Bytes;

/// What is read at once from the client, and from the server. Every open stream holds both.
const CHUNK_UP: usize = 16 * 1024;
const CHUNK_DOWN: usize = 64 * 1024;

/// An end of one direction is passed on as a half-close. An error on either side, or `gone`, drops both.
pub async fn carry<C: AsyncRead + AsyncWrite + Unpin>(
    client: C,
    far: Box<dyn Bytes>,
    mut gone: watch::Receiver<()>,
    linger: Duration,
) {
    let (mut from_client, mut to_client) = tokio::io::split(client);
    let (mut from_far, mut to_far) = tokio::io::split(far);
    let (client_ended, ended) = watch::channel(false);
    let up = async {
        let mut chunk = vec![0; CHUNK_UP];
        loop {
            let n = from_client.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            to_far.write_all(&chunk[..n]).await?;
        }
        client_ended.send_replace(true);
        to_far.shutdown().await
    };
    let down = async {
        let mut chunk = vec![0; CHUNK_DOWN];
        loop {
            let n = tokio::select! {
                n = from_far.read(&mut chunk) => n?,
                e = quiet(ended.clone(), linger) => return Err(e),
            };
            if n == 0 {
                break;
            }
            tokio::select! {
                written = to_client.write_all(&chunk[..n]) => written?,
                e = quiet(ended.clone(), linger) => return Err(e),
            }
        }
        to_client.shutdown().await
    };
    tokio::select! {
        _ = async { tokio::try_join!(up, down) } => {}
        // Resolves only when the sender is dropped with its tunnel.
        _ = gone.changed() => {
            let _ = to_client.shutdown().await;
        }
    }
}

/// Resolves `linger` after now once the client has ended, never before.
async fn quiet(mut ended: watch::Receiver<bool>, linger: Duration) -> io::Error {
    if ended.wait_for(|ended| *ended).await.is_err() {
        std::future::pending::<()>().await;
    }
    tokio::time::sleep(linger).await;
    io::ErrorKind::TimedOut.into()
}
