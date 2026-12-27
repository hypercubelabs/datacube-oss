"""Attach the pinned Kafka driver to the approved Unix egress socket."""

import contextlib
import socket
from types import SimpleNamespace


@contextlib.contextmanager
def kafka_transport(destination, tokens, gate_socket):
    import kafka.conn

    approved = (destination["host"], destination["port"])
    authority = f"{approved[0]}:{approved[1]}"
    capabilities = iter(tokens)
    original_socket = kafka.conn.socket

    def lookup(host, port, _family, _kind):
        if (host, port) != approved:
            raise socket.gaierror(socket.EAI_NONAME, "kafka_broker_denied")
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", approved)]

    class BrokerSocket(socket.socket):
        def __init__(self, _family, _kind):
            capability = next(capabilities, None)
            if capability is None:
                raise OSError("kafka_egress_budget")
            upstream = gate_socket(authority, capability)
            descriptor = upstream.detach()
            super().__init__(socket.AF_UNIX, socket.SOCK_STREAM, fileno=descriptor)

        def connect_ex(self, address):
            if address != approved:
                raise OSError("kafka_broker_denied")
            return 0

    kafka.conn.socket = SimpleNamespace(**{
        **vars(original_socket),
        "socket": BrokerSocket,
        "getaddrinfo": lookup,
    })
    try:
        yield
    finally:
        kafka.conn.socket = original_socket
