//! The C library of wasm32-wasip2 gives back the list a UDP receive returns, but not the bytes of the datagram in it
//! (`udp_incoming_datagram_free` in wasi-libc's `wasip2.c`), so every byte received would stay in memory for good.
//! `build.rs` has the linker send that call here.

use std::ffi::c_void;

/// `udp_incoming_datagram_t`: the datagram's bytes, then its address.
#[repr(C)]
struct Incoming {
    data: *mut c_void,
    length: usize,
    address: [u32; 8],
}

#[repr(C)]
pub struct List {
    items: *mut Incoming,
    length: usize,
}

extern "C" {
    fn free(memory: *mut c_void);
    fn __real_udp_list_incoming_datagram_free(list: *mut List);
}

/// # Safety
/// The C library calls it, with the list a receive gave it, once.
#[no_mangle]
pub unsafe extern "C" fn __wrap_udp_list_incoming_datagram_free(list: *mut List) {
    for at in 0..(*list).length {
        let item = &*(*list).items.add(at);
        if item.length > 0 {
            free(item.data);
        }
    }
    __real_udp_list_incoming_datagram_free(list);
}
