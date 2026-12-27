// Ponte TCP -> socket Unix para a prova dos clientes HS2 (DAT-279, CMP-02/CMP-03).
// O contêiner do cliente roda sem rede (--network none): o cliente fala com
// http://127.0.0.1:<porta>, como o código da tela gera para uma origem loopback,
// e esta ponte repassa os bytes ao socket Unix em que a API do teste escuta.
// Só biblioteca padrão; compilada pelo teste com CGO_ENABLED=0.
package main

import (
	"io"
	"net"
	"os"
)

func main() {
	if len(os.Args) != 4 {
		os.Stderr.WriteString("uso: forward <endereço-tcp> <socket-unix> <arquivo-pronto>\n")
		os.Exit(2)
	}
	listener, err := net.Listen("tcp", os.Args[1])
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(os.Args[3], nil, 0o600); err != nil {
		panic(err)
	}
	for {
		client, err := listener.Accept()
		if err != nil {
			panic(err)
		}
		go func(client net.Conn) {
			defer client.Close()
			upstream, err := net.Dial("unix", os.Args[2])
			if err != nil {
				return
			}
			defer upstream.Close()
			done := make(chan struct{}, 2)
			go func() { io.Copy(upstream, client); done <- struct{}{} }()
			go func() { io.Copy(client, upstream); done <- struct{}{} }()
			<-done
		}(client)
	}
}
