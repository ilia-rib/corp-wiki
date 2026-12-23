package pdf

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sample(t *testing.T) Doc {
	img := image.NewRGBA(image.Rect(0, 0, 600, 200))
	for x := range 600 {
		for y := range 200 {
			img.Set(x, y, color.RGBA{uint8(x / 3), 120, uint8(y), 255})
		}
	}
	p := filepath.Join(t.TempDir(), "x")
	f, _ := os.Create(p)
	_ = png.Encode(f, img)
	f.Close()
	return Doc{
		Title: "Регламент резервного копирования серверов", Org: "ООО «Пример»", Author: "Иванов Иван Иванович, инженер",
		Unit: "Департамент ИТ / Инфраструктура / Отдел эксплуатации", Meta: []string{"Версия 3 от 23.12.2026", "Выгрузил(а): Петров П.П., 23.12.2026 15:04"},
		Files: map[string]string{"схема.png": p},
		Content: `Вводный абзац с **жирным**, *курсивом*, ` + "`кодом`" + `, ~~зачёркнутым~~ и [ссылкой](https://example.org). Стрелка → и галочка ✓, эмодзи 🚀 исчезает. ` + strings.Repeat("Длинный текст для переноса строк. ", 12) + `

### Уровень три первым

1. Первый пункт
   - вложенный с **выделе**нием внутри слова
   - второй
2. Второй пункт

- [x] сделано
- [ ] не сделано

> Цитата важного решения.
> Вторая строка.

![Схема](схема.png){width=60%}

| Сервер | Частота | Ответственный | Описание |
|:--|:-:|--:|---|
` + strings.Repeat("| srv-01 | ежедневно | Петров | Полная копия базы и файлов на отдельное хранилище с проверкой |\n", 30) + `
## Команды

` + "```bash\n" + strings.Repeat("rsync -a --delete /srv/data backup@10.0.0.5:/copies/очень/длинный/путь/к/каталогу/который/не/влезает/в/строку\n", 6) + "```\n\n" +
			"```mermaid\ngraph TD;A-->B\n```\n\nСноска[^1].\n\n[^1]: Текст сноски.\n\n" + strings.Repeat("слово", 60),
	}
}

func TestWrite(t *testing.T) {
	var b bytes.Buffer
	if err := Write(&b, sample(t)); err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(b.Bytes(), []byte("%PDF-")) {
		t.Fatal("не PDF")
	}
	if out := os.Getenv("PDF_OUT"); out != "" {
		_ = os.WriteFile(out, b.Bytes(), 0o600)
	}
}

func FuzzWrite(f *testing.F) {
	f.Add("# a\n|a|\n|-|\n")
	f.Fuzz(func(t *testing.T, s string) {
		if err := Write(&bytes.Buffer{}, Doc{Title: "т", Content: s}); err != nil {
			t.Fatal(err)
		}
	})
}
