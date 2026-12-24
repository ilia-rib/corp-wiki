package main

import (
	"errors"
	"net"
	"sync"
	"time"
)

// splitter разводит соединения одного порта: TLS к вики, обычный HTTP к перенаправлению.
// Без него адрес, набранный без https://, на порту HTTPS обрывается, и браузер пишет, что сайт недоступен.
type splitter struct {
	net.Listener
	tls, plain chan net.Conn
	done       chan struct{}
	once       sync.Once
	err        error
}

func split(l net.Listener) *splitter {
	s := &splitter{Listener: l, tls: make(chan net.Conn), plain: make(chan net.Conn), done: make(chan struct{})}
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				if !errors.Is(err, net.ErrClosed) {
					if t, ok := err.(interface{ Temporary() bool }); ok && t.Temporary() { // например, кончились дескрипторы
						time.Sleep(50 * time.Millisecond)
						continue
					}
				}
				s.stop(err)
				return
			}
			go s.route(c)
		}
	}()
	return s
}

func (s *splitter) route(c net.Conn) {
	b := make([]byte, 1)
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	if _, err := c.Read(b); err != nil {
		_ = c.Close()
		return
	}
	_ = c.SetReadDeadline(time.Time{})
	to := s.tls
	if b[0] >= 'A' && b[0] <= 'Z' { // GET, POST; рукопожатие TLS начинается с байта 0x16
		to = s.plain
	}
	select {
	case to <- &peeked{Conn: c, first: b}:
	case <-s.done:
		_ = c.Close()
	}
}

func (s *splitter) stop(err error) { s.once.Do(func() { s.err = err; close(s.done) }) }

func (s *splitter) Close() error {
	s.stop(net.ErrClosed)
	return s.Listener.Close()
}

// side отдаёт серверу одну из двух половин.
type side struct {
	*splitter
	conns chan net.Conn
}

func (s side) Accept() (net.Conn, error) {
	select {
	case c := <-s.conns:
		return c, nil
	case <-s.done:
		return nil, s.err
	}
}

// peeked возвращает прочитанный первый байт обратно в поток.
type peeked struct {
	net.Conn
	first []byte
}

func (c *peeked) Read(p []byte) (int, error) {
	if len(c.first) > 0 && len(p) > 0 {
		n := copy(p, c.first)
		c.first = c.first[n:]
		return n, nil
	}
	return c.Conn.Read(p)
}
