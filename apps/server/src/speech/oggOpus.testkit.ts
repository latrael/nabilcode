// Half a second of a 440 Hz tone, encoded as a 48 kHz mono voice note the way Telegram sends one.
export const VOICE_NOTE_OGG = new Uint8Array(
  Buffer.from(
    [
      "T2dnUwACAAAAAAAAAAAAAAAAAAAAAAIotXIBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAAAAAAABAAAA",
      "SZW+VAEuT3B1c1RhZ3MGAAAAZmZtcGVnAQAAABQAAABlbmNvZGVyPUxhdmMgbGlib3B1c09nZ1MABPheAAAAAAAAAAAA",
      "AAIAAACqCbhHGjMuJCo0LzIkLS8wKysoJyMmJyAfFxwvHxoRSIIut2xWt/QAAUyxma0Q7PDL/+Syyssf67+14zAlPiJr",
      "ybJrx50MAmoaVKj2iSQufoyTSKSIV6yYhQNcJgnXbfqBL4bbkU65vE13RleKyd9rY4BohvfHgSANr0irdVXyIEicG1JR",
      "RQCs0Vf+6C1rIXc1eFKy9l3fOknm/XHQjvHGLPhQTEicG1JWziIqROyu9FtewlzLckLy6Jl0ImrYtfFGKtxRmHgV8QiZ",
      "1IG4OEicG1G0HL+inDmQFUxew2QhIx7RfWzcmmA3O4Hr7xwYwHdnBhI55DunlISwwui4FxWNUMdInBtSVs4jh/xcq3Xm",
      "qARf/ELEDdsA7EiA1WQ31/pE5IxKqAwdcjE0XR+gGbIuEkicG1G0HL9SJH6bUkZBTtmD/WFGcNzJWm3eYe3oItgGehhL",
      "xlJ+kg7PpXk8A7QiALl4SJwbUlbOI4h0pSxaw05WXGaNYkaX/gX2vu93QhLw6g8dmtDASJwbUlbOIipE7U1kZWMliRY6",
      "zChcVKYNuqfzQdCAOomPuJ/xJmMi6m0RJnOgSJwbUbQcv6Z00ocbqo4PnUTuZJQUb6b24Nz3GhmfN8TiLvX0SBVoOC22",
      "dFHCS5dInBtXZtpXeVXVWDV8D+pga8hssaNaJTfd/w3Po+xb4a94vrEEPZscCx1AMH67/oBInJOSVs4iKj+yijnXHQVz",
      "9x1Nq/kF76XctgePDALAnD9yrCc5oghk3wHQSJyTklbOI3ZynNbdoSa4NIYcNoClSV7Ok8M1AbaCi0Z7DYScpPGHWa4P",
      "WEick5dm2kl6jB8GLp2ehfAk0AtTaEKrt7FU0EuhOCRDkN33nC320IBInLlAVbZTK6iowvi+bcLiAs8YC+IvWFwNfGkG",
      "ZfkP90ebAF83GopInWkHS36JOpHjMjDnC6TEcT4rXWOa8w5SGLwfWDkFMMvLgEidaPl4XII1Z3Ad7wdji2ixvwh2UTcD",
      "1iL9qvRjW3AYsWUIvsvsSJ1o+XhcjBR5ah6CToa8yXc+YyhUhEPhaU7loh+wO/466+PwEWzASJ1pB0t+Yw6cDT1lP2Ba",
      "FGBJusqsMjRWqTc6ZS4P6DBInWj5eFyCAJT5V2ayZGBbSOCzI6pFL66bjsqYCnaKSJ1pB0t+iHe2g3QYJoqfaSkrSKSI",
      "fjNInrIsCbQf+HDXyqCBVcl5dmliAZjz4pAVollaSKB5bC/9c5YunWeAr352u6yQGDABj4KZbzxHXAMi0FyZ6MGzKqU5",
      "zhux95ftFHBIn/H0gDZDPO23/iLk8N9aHL4a3sMA4GrKsVNk5mbASJ/x9IA2QzzHhcDZhWnoHhaoHFceLM8MSZBIBhnl",
      "8lnsQh121wWwyQAHYA==",
    ].join(""),
    "base64",
  ),
);
