package main

import (
	"fmt"
	"os"
	"sync"
)

// rotator пишет журнал и начинает новый файл, когда текущий достиг предела.
type rotator struct {
	path  string
	limit int64
	keep  int

	mu   sync.Mutex
	f    *os.File
	size int64
}

func (r *rotator) Write(b []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.f == nil {
		f, err := os.OpenFile(r.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return 0, err
		}
		if st, err := f.Stat(); err == nil {
			r.size = st.Size()
		}
		r.f = f
	}
	n, err := r.f.Write(b)
	r.size += int64(n)
	if r.size > r.limit {
		r.f.Close()
		r.f, r.size = nil, 0
		_ = os.Remove(fmt.Sprintf("%s.%d", r.path, r.keep))
		for i := r.keep - 1; i > 0; i-- {
			_ = os.Rename(fmt.Sprintf("%s.%d", r.path, i), fmt.Sprintf("%s.%d", r.path, i+1))
		}
		_ = os.Rename(r.path, r.path+".1")
	}
	return n, err
}

func (r *rotator) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.f != nil {
		r.f.Close()
	}
}
