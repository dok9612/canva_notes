# Other people's work in this project

Canvas Notes itself is under the [MIT licence](LICENSE). It comes with these libraries, in `public/vendor/`, so that it works without the internet and without `npm install`:

| Library | Version | Licence | What it does here |
| --- | --- | --- | --- |
| [markdown-it](https://github.com/markdown-it/markdown-it) | 14.3.3 | MIT | Turns Markdown into a page |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.12.0 | BSD 3-Clause | Colours code blocks |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 0.16.47 | MIT, its fonts also SIL Open Font License 1.1 | Draws maths |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.1 | Mozilla Public License 2.0 or Apache License 2.0 | Removes anything harmful from a page |
| [CodeMirror](https://codemirror.net) with [Lezer](https://lezer.codemirror.net) | 6 | MIT | The text editor |

markdown-it, highlight.js, KaTeX and DOMPurify are the files their authors released, unchanged. CodeMirror is released in many small packages. `public/vendor/codemirror.md` lists them with their versions, and says how they were put together into one file.

The Docker image is built on the official [Node.js image](https://github.com/nodejs/docker-node), which has its own licences: [Node.js](https://github.com/nodejs/node/blob/main/LICENSE) and [Alpine Linux](https://alpinelinux.org).

## MIT licence

It applies to the following, each with its own copyright line:

- markdown-it: Copyright (c) 2014 Vitaly Puzrin, Alex Kocharin. Inside its file are also:
  - linkify-it: Copyright (c) 2015 Vitaly Puzrin
  - mdurl: Copyright (c) 2015 Vitaly Puzrin, Alex Kocharin
  - punycode.js and uc.micro: Copyright Mathias Bynens <https://mathiasbynens.be/>
- KaTeX: Copyright (c) 2013-2020 Khan Academy and other contributors
- CodeMirror, Lezer and the small packages they use: Copyright (C) 2016-2024 by Marijn Haverbeke and others. The line of each package is at the top of `public/vendor/codemirror.mjs`.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## BSD licences

highlight.js: Copyright (c) 2006, Ivan Sagalaev. All rights reserved.

entities, inside the markdown-it file: Copyright (c) Felix Böhm. All rights reserved. (For this one the third condition does not apply.)

> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> - Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
> - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
> - Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## DOMPurify

(c) Cure53 and other contributors. `public/vendor/purify.es.mjs` is its readable source, used here under the Mozilla Public License 2.0. The full text is at <https://mozilla.org/MPL/2.0/>.

## KaTeX fonts

Copyright (c) 2009-2010 Design Science, Inc. Copyright (c) 2014-2018 Khan Academy, with Reserved Font Names that start with "KaTeX". Their licence, the SIL Open Font License 1.1, is at <https://openfontlicense.org>, and each font file names it too.
