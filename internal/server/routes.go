package server

import (
	"compress/gzip"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/auth"
)

type ctxKey int

const reqIDKey ctxKey = 0

func reqID(r *http.Request) string { s, _ := r.Context().Value(reqIDKey).(string); return s }

func (a *App) Handler() http.Handler {
	m := http.NewServeMux()
	h := func(p string, lv level, fn func(*Ctx) error) { a.handle(m, p, lv, fn) }

	h("GET /api/bootstrap", public, (*Ctx).bootstrap)
	h("GET /api/health", public, (*Ctx).health)
	h("POST /api/setup", public, (*Ctx).setup)
	h("POST /api/login", public, (*Ctx).login)
	h("POST /api/logout", session0, (*Ctx).logout)
	h("GET /api/me", session0, (*Ctx).me)
	h("PATCH /api/me", member, (*Ctx).updateMe)
	h("POST /api/me/password", session0, (*Ctx).changePassword)
	h("POST /api/me/2fa/start", session0, (*Ctx).totpStart)
	h("POST /api/me/2fa/confirm", session0, (*Ctx).totpConfirm)
	h("POST /api/me/2fa/disable", member, (*Ctx).totpDisable)
	h("GET /api/me/sessions", member, (*Ctx).sessions)
	h("DELETE /api/me/sessions/{id}", member, (*Ctx).dropSession)
	h("POST /api/elevate", member, (*Ctx).elevate)

	h("GET /api/tree", member, (*Ctx).tree)
	h("GET /api/pulse", member, (*Ctx).pulse)
	h("POST /api/read-all", member, (*Ctx).readAll)

	h("POST /api/units", adminOnly, (*Ctx).createUnit)
	h("PATCH /api/units/{id}", member, (*Ctx).updateUnit)
	h("POST /api/units/{id}/move", adminOnly, (*Ctx).moveUnit)
	h("DELETE /api/units/{id}", adminOnly, (*Ctx).deleteUnit)

	h("GET /api/users", member, (*Ctx).listUsers)
	h("POST /api/users", member, (*Ctx).createUser)
	h("PATCH /api/users/{id}", member, (*Ctx).updateUser)
	h("POST /api/users/{id}/password", member, (*Ctx).resetPassword)
	h("POST /api/users/{id}/reset-2fa", member, (*Ctx).resetTOTP)
	h("POST /api/users/{id}/active", member, (*Ctx).setActive)
	h("DELETE /api/users/{id}", adminOnly, (*Ctx).deleteUser)

	h("POST /api/tags", member, (*Ctx).createTag)
	h("PATCH /api/tags/{id}", member, (*Ctx).updateTag)
	h("DELETE /api/tags/{id}", member, (*Ctx).deleteTag)

	h("GET /api/articles", member, (*Ctx).listArticles)
	h("POST /api/articles", member, (*Ctx).createArticle)
	h("GET /api/articles/{id}", member, (*Ctx).getArticle)
	h("DELETE /api/articles/{id}", member, (*Ctx).deleteArticle)
	h("POST /api/articles/{id}/restore", member, (*Ctx).restoreArticle)
	h("POST /api/articles/{id}/edit", member, (*Ctx).startEdit)
	h("PUT /api/articles/{id}/draft", member, (*Ctx).saveDraft)
	h("POST /api/articles/{id}/submit", member, (*Ctx).submit)
	h("POST /api/articles/{id}/recall", member, (*Ctx).recall)
	h("POST /api/articles/{id}/publish", member, (*Ctx).publish)
	h("POST /api/articles/{id}/reject", member, (*Ctx).reject)
	h("POST /api/articles/{id}/discard", member, (*Ctx).discard)
	h("POST /api/articles/{id}/unpublish", member, (*Ctx).unpublish)
	h("POST /api/articles/{id}/move", member, (*Ctx).moveArticle)
	h("POST /api/articles/{id}/author", adminOnly, (*Ctx).changeAuthor)
	h("POST /api/articles/{id}/favorite", member, (*Ctx).favorite)
	h("GET /api/articles/{id}/history", member, (*Ctx).history)
	h("GET /api/articles/{id}/revisions/{number}", member, (*Ctx).revision)
	h("GET /api/articles/{id}/pdf", member, (*Ctx).exportPDF)
	h("GET /api/articles/{id}/md", member, (*Ctx).exportMD)
	h("POST /api/articles/{id}/attachments", member, (*Ctx).upload)
	h("GET /api/attachments/{id}/{name}", member, (*Ctx).download)
	h("DELETE /api/attachments/{id}", member, (*Ctx).removeAttachment)
	h("GET /api/articles/{id}/comments", member, (*Ctx).comments)
	h("POST /api/articles/{id}/comments", member, (*Ctx).addComment)
	h("PATCH /api/comments/{id}", member, (*Ctx).editComment)
	h("DELETE /api/comments/{id}", member, (*Ctx).deleteComment)
	h("POST /api/render", member, (*Ctx).render)
	h("GET /api/search", member, (*Ctx).search)

	h("GET /api/moderation", member, (*Ctx).moderationQueue)
	h("GET /api/notifications", member, (*Ctx).notifications)
	h("POST /api/notifications/read", member, (*Ctx).readNotifications)

	h("GET /api/feedback", member, (*Ctx).listFeedback)
	h("POST /api/feedback", member, (*Ctx).createFeedback)
	h("PUT /api/feedback/{id}", member, (*Ctx).updateFeedback)
	h("POST /api/feedback/status", adminOnly, (*Ctx).feedbackStatus)
	h("POST /api/feedback/delete", adminOnly, (*Ctx).deleteFeedback)
	h("POST /api/feedback/{id}/comments", member, (*Ctx).commentFeedback)
	h("DELETE /api/feedback-comments/{id}", member, (*Ctx).deleteFeedbackComment)

	h("GET /api/reports", member, (*Ctx).report)
	h("GET /api/reports/export", member, (*Ctx).exportReport)

	h("GET /api/audit", adminOnly, (*Ctx).auditList)
	h("GET /api/audit/export", adminOnly, (*Ctx).auditExport)
	h("GET /api/audit/verify", adminOnly, (*Ctx).auditVerify)
	h("GET /api/errors", adminOnly, (*Ctx).errorList)
	h("PATCH /api/errors/{id}", adminOnly, (*Ctx).updateError)
	h("GET /api/logs", elevated, (*Ctx).downloadLogs)
	h("POST /api/client-errors", member, (*Ctx).clientError)

	h("GET /api/settings", adminOnly, (*Ctx).getSettings)
	h("PUT /api/settings", elevated, (*Ctx).putSettings)
	h("GET /api/port", adminOnly, (*Ctx).getPort)
	h("POST /api/port", elevated, (*Ctx).tryPort)
	h("POST /api/port/confirm", adminOnly, (*Ctx).confirmPort)
	h("POST /api/port/cancel", adminOnly, (*Ctx).cancelPort)
	h("GET /api/backups", adminOnly, (*Ctx).listBackups)
	h("POST /api/backups", elevated, (*Ctx).createBackup)
	h("GET /api/backups/{name}", elevated, (*Ctx).downloadBackup)

	h("POST /api/ai", member, (*Ctx).aiRun)
	h("POST /api/ai/test", elevated, (*Ctx).aiTest)

	h("/api/", public, func(*Ctx) error { return errNotFound })
	m.Handle("/", a.static())

	csrf := http.NewCrossOriginProtection()
	csrf.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		(&Ctx{App: a, W: w, R: r}).fail(forbidden("Запрос с другого сайта отклонён"))
	}))
	return a.wrap(csrf.Handler(m))
}

const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

func (a *App) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		id := strings.ToUpper(auth.NewRecoveryCodes()[0][:5]) + "-" + start.Format("150405")
		h := w.Header()
		h.Set("X-Request-Id", id)
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")
		// Не same-origin: «Орбита» открывает статьи в одном окне и должна находить его по имени «corp-wiki».
		h.Set("Cross-Origin-Opener-Policy", "unsafe-none")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		sw := &statusWriter{ResponseWriter: w, status: 200}
		var out http.ResponseWriter = sw
		if compressible(r) {
			gz := gzip.NewWriter(sw)
			h.Set("Content-Encoding", "gzip")
			h.Add("Vary", "Accept-Encoding")
			defer gz.Close()
			out = &gzipWriter{sw, gz}
		}
		next.ServeHTTP(out, r.WithContext(withID(r, id)))
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/pulse" && r.URL.Path != "/api/health" {
			a.log.Info("http", "method", r.Method, "path", r.URL.Path, "status", sw.status, "ms", time.Since(start).Milliseconds(), "ip", a.clientIP(r), "request", id)
		}
	})
}

// compressible: сжимаем JSON и статику, но не файлы и выгрузки.
func compressible(r *http.Request) bool {
	if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || r.Header.Get("Range") != "" {
		return false
	}
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/") {
		return p == "/api/tree" || r.Method == "GET" && (p == "/api/users" || p == "/api/articles" || p == "/api/audit" || p == "/api/feedback") ||
			strings.HasPrefix(p, "/api/articles/") && strings.Count(p, "/") == 3 && r.Method == "GET"
	}
	switch path.Ext(p) {
	case ".js", ".css", ".svg", "", ".html":
		return true
	}
	return false
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(c int)           { s.status = c; s.ResponseWriter.WriteHeader(c) }
func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }

type gzipWriter struct {
	*statusWriter
	gz *gzip.Writer
}

func (g *gzipWriter) WriteHeader(c int) {
	g.Header().Del("Content-Length")
	g.statusWriter.WriteHeader(c)
}
func (g *gzipWriter) Write(b []byte) (int, error) {
	g.Header().Del("Content-Length")
	if g.Header().Get("Content-Type") == "" {
		g.Header().Set("Content-Type", http.DetectContentType(b))
	}
	return g.gz.Write(b)
}

func (a *App) static() http.Handler {
	files := http.FileServerFS(a.cfg.Web)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if st, err := fs.Stat(a.cfg.Web, p); err == nil && !st.IsDir() && p != "index.html" {
			if strings.HasPrefix(p, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			files.ServeHTTP(w, r)
			return
		}
		if path.Ext(p) != "" && p != "index.html" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		b, err := fs.ReadFile(a.cfg.Web, "index.html")
		if err != nil {
			http.Error(w, "Интерфейс не собран: выполните make web", 500)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(b)
	})
}
