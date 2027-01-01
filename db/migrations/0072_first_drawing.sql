-- 0072: the first drawing for Didi to shape (ADR 0142, step 1). Never edit an earlier migration; add a
-- new one instead. One thread and one message, and nothing else: no new table, role, grant or policy,
-- and no personal data.
--
-- Nothing makes drawings until step 2, and Didi should be able to try the picture before that. So this
-- opens one thread in the project `foreman-app`, with the health view that MiMo V2.6 Pro drew in the
-- trial of 2027-01-01. A database without that project gets nothing, and running it again adds
-- nothing. Didi can close the thread like any other.
with thread as (
  insert into factory.chats (id, project_id, title, created_at)
  select gen_random_uuid()::text, id, 'A calmer health view', now()
  from factory.projects
  where slug = 'foreman-app'
    and not exists (
      select from factory.chats
      where project_id = factory.projects.id and title = 'A calmer health view'
    )
  returning id
)
insert into factory.chat_messages (id, chat_id, kind, body, at)
select gen_random_uuid(), id, 'persona', jsonb_build_object(
  'persona', 'designer',
  'seen', 0,
  'text', 'Here is the health view for the top of Work, as one live picture. Tap the choices under it and watch it change. “Use this design” gives your choices to the team. Nothing is built until you tap “Build it”.',
  'card', jsonb_build_object(
    'kind', 'drawing',
    'drawing', '{
      "title": "A calmer health view",
      "height": 378,
      "parts": [
        {"name": "What is loudest", "choices": ["Sentence", "Coral tile", "Ring"], "first": 0},
        {"name": "The other projects", "choices": ["Small tiles", "Plain list", "One line"], "first": 0},
        {"name": "How loud it is", "choices": ["Calm", "Bold"], "first": 0}
      ]
    }'::jsonb,
    'page', $page$<style>
@font-face{font-family:Nunito;src:url(data:font/woff2;base64,d09GMgABAAAAACJsABQAAAAAQFQAACIBAAOaHQAAAAAAAAAAAAAAAAAAAAAAAAAAGnYbjmIcMD9IVkFSgRgGYD9TVEFUgQAnIgCBBC9WEQgKpGycdjC6DAE2AiQDgSgLVgAEIAWGYAcgDAcbrjoVctNpuR1QgkpsSBSlcjOc/f8hgRMZ0s4HmP4BOOBXHNLIQtaVYzUWIRUjqmxBDrrAbkXXjodBTkZefW1ZTFO1YjDuyLwmsv1eq1ce9BXTB9m7Wd44yE5Hpr3CCitstVc4/s9urz0/hvfOTGd68MwRGrsmF55Pnf2fK8sQ2Q7aId6ZTd4HxI6Iog+IRUNELddEogpus/eioSScNjxu62ddAALbHkYRKSXVsg0QPERAwiiw47L1suNXxv+u/f+bHZyZDB+6gB/KIDSqOv1h1vcVthW6rvXV6B7hhUODSSbZ87nVu+ypst+lStJd00WrtCl6s69VXq9VXqqr4rZ7Zpwjw8LMMAyMwAAr7Lxu8qVQCiUBEhJC8CAVo0Llm2w3bLfsOn4Zxr9sNyx/mO7d9kX0XNuFdYVcrxSruRqPgeer28Le62vBeSASJxBEEDVNi5sWm1i+rrCg1HvWtN9yvmab35RNs73zaQ2R5+ccvAuuQTMX1n9RhaZPijppCt2tVtJ6ZTpbH53OJJkkPcnEWsODAghV5quE1346PeoDSOVXaYpUqXD6NGWqMk2J0yc6qlkSmNnWqVKVn5/s9m8Sby075RCRkDcuSLCSpnP9dRlOH1buPm+doKFQmz4SgkeVt8bUzBKKzirrXVULkIjdpFrecDMyIZTSkFHkE9TPvDeTs7Pzs/fBf/lIgVJGOZNciVhplUUVXHl+JLw4ISUBMMwZJG21zU67AL7JJx0D+GOnHAeQDPCINOXoQ086jnGQqGhUpcKwyeQqBwhNf0IFVL62bLnyJdDELvFFsEtVGF1aPWNqfNn/yfEfOV7Jqyrf5QK/T2Dha2zPCwb2R3EpA5i7DMhsnyHj6CWLTe7bnLQuSIL9nogEuwMEQSAAJpQZqnlw4XfMnbiY9E7UJ4ufGHLvEYILNya4LKvB1ZG1HG4ALuxzq76WOeFfi6S95hKayFpsmxfvkQWYuVEaweCadvgXwgpwROXZfOB/lmno1a8LGwzZqfXCeSHMtDNdvQQep/dFuoaWk+FkHTC1ukWrg0M3xiHsFhfv1My6cGqv+S1OsvJMPpUC1MzB/+tD8oU0yBtTnmqDfFp8jJEW7H0FRTanIT/SPyjl8NInSOfNlP0Y+ydo2xGMC0P/LvzR1xBzLbcQ0acGiP1LbDyQB+3N3u/B14Ym0le52q0Q0EmOW8wlrVYX2wFryjosH+maM7xPZKeAiP26NhcrAWOX0bf3tXaKno+zI/AjhIv3P2TxHMoC2bUfs4lhNQ5YmZXAWnSO0vjZh/Sgtb4zs50enrtCk5BSpECIQfAp4RFSg8tiQsJJqqKqhj4JERGZCF8XcNoa2Zw6xRCjKgsoPJpcER+ogjVFSoSc57Uc4njRguZOyqRYqkg1qSiVpUDSUl0SSUm+VJJSyUiehBRKiVDAz64XXMkqUr+kn+Ub5BF286Ny9lnfhAV+7q9vut9gCONCyVSSWpKlebFebJSalU6lW+3V+tkgG+WjfNyYNpYGq4/XGa873QDNXCEKTapjZbwsMdVao1Y2JVOXPNF+Rd+MA4toVZDrzK2qK7ZHeMeguRTZj5zGrN9CnPHv0PfLDYYm38/BRq8tK9GqfLeb9lCS6jSqgmaqrTSVePrhR5wi6E+ztUK99IQuEQ07ryRAiZbroJ7j6vDl13hMoPbYPKTlyBuiYh1KRlIliQvBS0t0a5hm/NIQ5FU0Gc+pJ85OQkJFMifYTXSD5x+SM8K4BIVExQg6WVkDFRUlzooG/d87kfsHI3wJn3eFy13qIhe6gPAIaPkeuSaTgmmOsMK4QBXp0xbRqSo18cmvsCaTAJRqzSVsVbfUJepvSmOWdk6BP2yudBfT1wEFPaDwwbL4PoZ2YbnKPkoqiLAxuMUAVNgz7de7E4w6S4XGbN3ZoLjSbKWXU3lUCoPCzTLyECqTmquW8TIlohwqhSWxMVO0QnoGi5IqpFPCI/s2pXdsPkwePZjZtnbDHtLIoayIkWIObTjQUS5OFVWSRw4lpMw+F0r9Z9lKJckigYTvS7UrrFaL1XJ8JXbCZ6ah5L1yzpU+94rIL57DGLVI2jKQxZIxB2YkZqpfHS4VbzRa+iE7Hoxwd+1htN9m2FWjnyMoXj5CX4j9fxnH7C8Nz7H4xle+X4rY3+bY9VgkjA1+zDR+jlrkObUj8V3dZwea/OVa5xlXFZv8YzFXbM99xgIVX1fIsIm4WyqUJEZwtukI0aUMyu+D3UZZBfMKyJWdsvHjzy0jgETS7Az9gKNSAZsv6Ih6UsdjjJfvaNxdeNjnY5hLX/uAfxkNzdCoFj6RNhCalav3yT1EJL4PTC30U5HKXbmrWsBeoiAn4PVXNY9qgHqmaQZHYZl0hQcroOTRsjWRsRLf/G+7MXx2NmfKjse7y3g4VLmZk3PBzrVQ8Vko1M+/o4y3imShUBY02YyPK/dIPGmYa47NtRCJGMciArIuYrXSju9nMAy61WvgFkmZEngCjNt9fRjphLrHkfqMZca8Ypu0+P8qSyrhCF3VrpO8DiRYvTi9TioNuLoWHbli2WXV5mQ8+nV9YM7vf2buuBOvhEln5brN+8uavZkVpKpvayMo/18YK0s2zbe1iETIhjqD1igUKSPKCJO+JQIE7g17THLIZijLPHWFqgeR2Ajx9YqMjRIjEcm6d5NTyKFg9HuKCel3nWibfoS+nJ4JWeyUNksoIbrcOTbymi0Qam+nxrED/WeKFl+3X9AkfBl6shMSKA21ZLc0DxQhTR8ukkRuTKgci2NL1+yhV3Z315FIOn7PeFvYanN6iTzIX3CaIAUDPPxqFKYQGlxq9AatNwbKMvXQV7Bo3RMVWM02VMmMiMoK7u8oMM9uCzkrMWS36beraAxdLupB+ubOotFmDaB9M/Nz6Ugw5jk0eGye+9AcJdqyY0p/f3DaD5o3m9NaHA7CMB22A79Yvrphy3+BpU5oDsYp0n3a1ZF0/aaE2eV/UzaszJZBMwEXGGCEwLd9k9viNl1lm7x4CxCun1p3ajqJDsN1Mzoftl9RzhoDdGjfxWCZw0mUOYIXoZWgERD5EFHTYSXCQJQwrEI+jAAXZIAE4+8MN3rTYUXsWS33paq4CqZz4s+rmC/U2jGYYR56dziOowje/wBPe4THVdAnUfkEMkKs65qR2S3TSgPVVIKdP1cpusvBJP22NCPXCTe8prkOdp89G0aFhQGRMIjRAB9BtcA3fugulgtlxtNWaOj3mphVVnuEreeVMP5aVxZ8B9u/ui5TuGE6IGTRQKM3s3T3fuU7RHDdnxPSoORg9VZNb4lP01tvwfAa7HeyGDgA6gDTgBagTlB39I9aQmGXERJembnKX+eU42Je0FoZqIcEKem2WHp8XnNva6FTWcLqyonq6Xlwtdbzj45ZfF+udsm5Qf2Y6vK6IAeHf3mj/h18/v2xFZnQUqgTzLPTWTRaAT0SEtRVN1SMvfUCGVO9uyJ2p8cmvjYJZtJodLhznhjifNrGjJFzDar3uGsulaLCIvcEdx/py3oCI2IWTZdbl1u+zM9R4XX4G5trgAMFGrCzp7t34vgCQswr1QUCtS75UvSNq4MGAC2YpkLQEOCnempNNpM3nx/CKMCJjg8WjHX4TIQv6PxJDA000DE2MrQADc9fjwuty7yUnnEhM+tARvohqPx/IIlz3qXEHcaXdTX9qVXkKxEkf5yeRriw5aWG3peViU9uv1OC0Onjrr75TPrNe+9msWlI7X/vPkm8KYbej3tCNPjf0+7/0O0Rj39x7I5RBPkR6YWhoQqEnc8VRR2g/KgwZDHbvKantPRqu03vyucKXgrQmeOI9/QWR7Doh//u73RUjCFQ+FpHDiu8X0aKWqyG3hITs9qKhTjaObnKil+yhgIZAy/QgMjERoHDU8biOFZv0fT6SthYZ93YWQ0+lpIMQgd/kuPFVsiI3kHAKdQhFCD9VVGIJXyQlwCh+49EirsY+wk4oe8jq2S0r+vnPOWcbXEjPONGXo5/USX6zXO1TG4Pc41SX9of6+L4O8p9L7+UZ9jMy1FHKxF7qt2iwdtKIGqMXhHfZ/yfgOk0GhMmBkCooZaBGd71Nsz43fiXDt0/ftZVmDJ39+lm6PeYvWJB2E5hECggGGS7JW0lZY6fNksB+ueyUyxEnaDqqanSCkHWVXOPrO42FiL03NjuFdn7VsRyYTpNVHtsTcMu6BfwyoE1a/weK40mC44uz1i+POaD6XX+JcvTl66MWah0WmbtmjXxXTC8Kr56rWTV2vgqaOeRWkh6duxt8e4nz8cXptKKR5edyVl+ZtREoxaQnu96yD/2xjVSIZVavHnjzdzxvkYmQOdfGlNc49jEvX61FkXNyuy9K/sK+7+0TwZJMnn6xRPD+h3dAf+UaedOLv9b2dkV9LtC/mVr1/lHQmWB0bVrA8ugOzcVDCuQOXrJirp7se9Cw/cXV96fTKGykLpJiAJGlAg0ezoQ8p5N738vkFYrLG6bS1aa7X2I/RtuutDTJTAWxSTKkFWc5deVXXnlg/QAyoIRNgpxYxpk73gw7Pgv9saVaGaB2plrktgChb4iVAXTVahdbmeaxIYik0NWmtl9of6bpuGHfR1co6NerPYbJSzXzk1kN9lf67YaytsU0E5oGAwyQRwhr7upuLy0hkZvSLvpQZUwrEQ9gyBs+XheRvrGNMgUYy/75fND4f9iD5ZEsxVKF4+Hy5ylUZekiPlSi5gCc+jVqAoJoWwYZqP5mWkbq6RGol6vaSRwY1ObESJSNug3b+yq5o966tuUhLyea9/vCn3rv5BTlMHHKgvls2I148t1wbBEZ6vTaxsxXN/SZHI5pYSA75LL+U5CKG0qhHxnyLW/HLQf1eqeYe/mtWr6kFIiS5EATG2sVpd31UCSlPbKTFGbUugtKviUZk/11mIWQ7BNWuRulRqDFgnH/f+B3DU+Uu+xmaK9Mh8RjmAEHrGHQ1E7TkSxsglKR16F0BLEPZ4AbrEECOivyGJcbL8z9J24Umbp7Pqjorqyx2yyE4bmRhMupcULyfpY+EqZFBcKGgWu5EH9+xPwzj07K56dC67VHNf2Z4UEdLRDmtNu9u0r4zYMOQuvw1H1Q/qrd0f9iyf7P+MrA6r4s1j0+eBHcmnI078MV4bPRV9E2cix7l9NNfld8pFZH1vAvyfD6Rdpe2Jn/a14zv6u/ad9+IyFqixxpwpkp1Zb/veBk3Cb2Z3EqIxzHnAknHhUHJ0WKdcvwj9aBQo7RJR18JOBFhh26nYQUVX/7+JupeP/+zBW//9gXOsjH9+QMg1n62JYusaEAZN0uFuU6Aejnx7GwYmVIcTx8F1CFdr5d+NuKIOO/n3rtc9R+EWfD9v/uBAhELqNByRrVZAko1U4pQCUwrvNaG0NKttP7a/9L23pr+0LJ0xekDNffxgja4YQ8AO7zQN80a1AokB2whuT0Qqsiv0U45f/b/7/xX/r/36Rz2dzQZ2rntAPI7lyIQKfrb2xvkIBmC69u1Q0XlElHwrL00Flh6g08DMs8LOc4vrjRxGyrEl7oDUAl0FSzRQwxFhJb/MdTvG3QQsBwwJXww0XTOhMDPlv/wrcAAzU+xJBioKUDgapVTFRGGcEJ1mRo9IRjr+1Ec1ZBSgq3dKDbKkKwFbroV5/nTQTZ4Z2vz8CtudMRygLHJiyhpgrdCBW5YNVl+oeMhbJfmFlFgX1cruhgTAmtLd2BAQ/Ctg/igZwkCo9CrKtVpZV+Zg+mEzd4d73MSC5n8EAE3HYQ+UG2a8V5WCtYLeCLJcincQEFBhPr4KzJMjqojajLJQbqiGun3jZV55/UjM6sqHeReCz3RaekIs2ybvKlfLzJu3gmPpl3fhIu/UbpBlQ7ksE7zbihE0p/D/kZaMJhl0GRhnESmgiboWTblgXJkoG9U8yBih22UDN7wXh4789+otdlFqO2kDsACeTuCz++Zze7kZct9tI+3esWJ5xnke+F2CdDmeq3z1EKhJuJR1ogTmCfrWUALVDJhL/Pk5S8NUqrFQ6oDKYpj/snzHDtqYrV4iNBQZ9iSADw3926MN76A/DcOB+UumazCRjLIooEXOutIwUS1eriWugY9tNM6nsFhGYEDKS0MMJZX6iIZovj+85JArjHEwdcWjAqZWJ/GT152g9NoZ5PGzhzbaI7d8PVnVl7PA+zK9Q5YU0ssc4jXldzaAkVqCOhEpDLuw2BNCiKE4gHGGPybqviXTXudvnnALLEyQrIwkNjOwW75+UMv/rOMyhcV9nQficBTmUsRQqqwgSyHSxSooedhc6mqFISycRXJIYMkMPKGOcnCjXzPBtjDxoMLNgX40PKcMGDollZxG5hAVNJCkljOcb4eoo6qCod8exu3Hgaqhq4VucJqSATI9AuZDk5Gumjxg0j/egOfYV8PnkkSwiy7OtgvnCeID8T2Om6d1s9zPVCRyruONY6tAlypBJn9C0ooYD2E4RS5GRVORbBYwMxD68dlfg5aVn0NHnslGLWpeX667vu+7deoA+1TwOp2pkGphCdFrdZ7JTpotjHFmBbDsNQZqMMoqeM8rI3rIFr/OYhh/VhUUPBte5GWW1QqAW1KqyWMyZDlSpi4rQ5NfZjydLgnTOpTOzBCOq7DE7VpIkdkXnWKIUzWAQOnagJu4qPBKNRMHzy3yCcmYxl1tsZJVhO5kGOkkdxFya49XqjefRMhHjBs65hwToTRy5ZpSTyk46xxLmsQwOc2tsqUmRxjtTQ3qRXNVP3lAWkUM6MXpatGbM9Lf0pjxZcZWzDPOqSETeG0qpiJBNgtAETE+LJqs3UkLpWGic5QmI5B/xEQC3KTzdt5x8OJepHxrxJbJG1y29ieMVN/aDXnNkVw+WuzNSFnIGTdMgZqKyusUWCN2WYoc5z38kyn+VgyEn29s7u7hD960ptM/VX1MATAFTTLOKXJykt8yI1Jwfo+1waL1PL2Z3YKpXJIG2ZiNvRV3TTkbs0ck2GTEuGeGRJt5KC0JURNxqb4vkmmiyg1dXvkkH3wqkLWpfXT7OqFCO7xSDWlp5hzaMQr/0EXaPCGG1ncY15EQ74khZEVLOtUcnjlse8qiQg3jTjb8lWa2IpL4Sj/XXSXI7t2aGZxY9rO6NWAcU4wsjAF85cUCcH0NPBeA6P4XMsziJVdKZmWoVzRMAtqUdcYCZE1ZneBQN7eg/u6ZNFWF1aBjLFh2TWMBgIcFSbNnaxTc2zWY5k9HaXkemN5uI7W+fV5/rSEqf3e5v/3i7u9u9RQhyXMrmNJneGNUOA8FYCsJyWoMufRRq3w3E9IfaL3bxDymKw6F/QpLmLIddzT57nm7roLlNZfsbL6X61bnxNVZX6R9NAbnLE6nnwyr6wM3qrQkr7kgapXTEEUWbIgpI0FiTvqeAzC7TzDO2/ejaTuhcDEg4A9qJ66q1p0pptYXrMVWOCqVls68S8K1kVG969XwhLbtxdNzlH7FiOGUPVgd8C7y+9MPZeM8l/xujMiyr9IPii6zENUnPk/PzbBEfg32Hgy1FPXVCw9fKBtWL8+rWLlTNLTfP4i9S9KbHT24+GX7O0BSe1oZrEsBki5DDcTA56/7YljZocg/LtD9u7Yu9n/bBBkzAdOPsyCONJj630iDcISeOJhsbIMpSwOZp4YWpIsJd1J2bbG1xZU6yNMuqIXcohXDI55aHkITixM711zByMw5t+AoUYBKYVG8yWdNKKjOXWRwl6UyvBlOZiZ3qIypVD5LODjEz5OEMewS3bKub6XmLSutAyDXPtR0ak3ktkjfhs2WWk0k9b1b1YgWqdEKotrO0UXMCvrW7eWb0w9n2CPYNq72CCXVFkGxjPuuRon++3Y2rC1pzufYhX+JiDLAYwNJeugqUpa0qKAeWi6ub1ZqGC97dvh58XeF+nkOEMlarKpURVnEobpcCq/+fHG4uAm9CYCQx5h463hAI9/qhqNpknWdv5ZSFbyCc6Wpcky57s5wP+eHOZWPuVd2nSwmh/FFhHYb1SwMmK6zxBmZJIEQQvJupNFsX14Pc52hyzrfCdLIS1GNFr4grGaOAD2/EcWVCwFeKioGretDvDwbvnfNmvQlYQk8cqLSYrMPpLOgfFeXGTglOAXkRurvgGgb2cvsBV8lLFMpMuUh7/cHcwn4RD/YBx5oK8D4saci4FXeWydrgvq0Biz07xPBnC1/4wFL1oL84enQuw95OYXq/U9BCGLyytLR8ii9Bpy8R7A6NlkDnbHRMjwTrChKKjPno3pF2JI+yCiOBoU/PTwMSoyI0LyTKroHolIFuUWPvKBfr1GZDP1lP2+REWSp8emx3AV5WMjOY56WlOTYaqYSa5XHiMIvF2ARk5CgenRU1E6UXYci6JAyg9RAwti7iNC8BZLtGCNO+xfQkTUpyA0QHftiKwdEOOdnC1S2FCJxgJ2FLuNwPPaKHJdC4wl2tJkicRtRSRvgCa3EcpScu+KejR+/tUDJkJRsGIpBSxtwtxIFG+RvJvtVa933fNWt5JhOGAJF02mVRnuhexAKucT6LwZ9F/U/9t56dljt5etc0Dpv4wUzLPN6Ge4rWt3P+vKo87/9u58Z6vWpmmatiKLsTX2Io/XvSTSU6z1UO8aDOkiSy7kW6PU6khjYQEY8OkFQRh89RPapM7wxtbPhjuyc/2ZhauYcPakvHtYxcsLMwkOTSliGAPmxGh5MFI4E+R6/FwYu7+4ksMADDe5sVBLkPs4+IKPpdeRcVoJfUuRA2SW0TUWZ33PM29+Jnq1+/30V+N9HBJiv2IeyaOY362xN2/LSZADxNxLTPAWpFCIn3FA2Ma1zwvJ9ALzrVu/egGlS/71JDp9QME0WLWFq561A9WzCF72VgcMmp8CBz7LFMs9gFFDvHVDRXyl9t/8VGdCr7zdNZOGOr+Z/tvXBZWqrvpjp0zE1mDeN/WgaXiVTVO9IVJCuSQU7aIwTdejmNAbDjPjz2FLbETZFXwjkuSkMeog9Q0ZEWjc77vKtX0/bEQQREPq38HDGmbEu2qF7G/TFVH7ijcMmc88heUhMMe+gn434CGHYAkGxS00DaZpVW9/7Bb5ClMNepgAAg9SMd60Azu3ZVpgeVKKzKpsfP5aa8RBkjUorJREhJlBE5g8lZkxRw7AAx/3TmdAcga1fhcL344wWM4EDWs9JGRFW+AtM6PgIbsO0i1w/Jse+64EgBaJmPxE5vJZh6s+LnTemUtrPcyEc4prQzuRvglvWoGN1DPJDazYqzBshzSw4wi2mwhtmb7j+GbFaD4Wai9rY9LaWFFAAIlVv883NRWikAS+mYGtYpjNG7tbXzTYOCE+pDfhl+tYLPNwQwXyJIwhTDogADP8ZVYNkHn/DDFFnLBDJcxN4UNjY7qaOK++DAOjZ97sJgAbKTn3lFrvnNgHZ+AQl961WVEZ4c2Bhz4VzVkEk69U7J5YvZxcX4KPeL/1b+XzJgHsaZQm79he5x7HyDCURBtFOsrSA05ON31p6xDAlSXnVToIdZ0/UF/Kz6G0wumAdWENWiHONur/GjSQ6khKaYZAlgGs4t6/x8itScJwcHkxl58umKnI/Ddu52TUwVaGg0WMHLdclu9xvFjkr3wAryq/Gx85m0iRwvgWNYJyCuFDWb4jHRqmG09jv4gdc9+4D2pSmIvc2M95LG8I+fiyha/zX/7J+Ak3DK1gfQk93gL47KLOVVb5DOwzDN8zRN1WcH7HLGOIuK/x6pKvGvz2BMmaEojwBdCQplFMnGf8xct1FcaE4OLTrYJERl8h/VdJI/goN1Z5v7ghiG7XKmhRagGhrqcc6oI8LGGkJ/z7C67hXTHSpnoWVclQcdxmwTamHVPcfyU+5yNMDl1hMYi92VYnhw63Il4f6zf2PyeKv1suwNTmdJ5L8ZkpmZadTe7Nu6d3niiQb6NSLLfzH7BqG5UEyY4gm6iYt/1YfozB8aBsPDnAC/dmD1fnd3rrVN8d+H4UgY/l7/fhbeObjo7cviPZzM628zquzNC7+/v46jz+GkYzd/uBDGY2s5VE7tvG4JosDKU4YjM2jon73Yt7HSxZgQKIRKiPlBf0Q3ZgC05CwuBCNbTJ7CjOk5M/tBNZVx659A0T1bCbIwRrDRHCcf2o9BKpzEsbe7K1jCZMB8qpEjBEzZz718CTzcH8chNqJUjpF90A+hf+BA80FZ7wgn3Gj3lKZod5yWeM2byuG1UYcxGPvYl8Sx2C8Cxe6BA1qnE+W8QDZDdEQfcQaM+XsHn/7VdaOT7aB1dMKtbFGepFFCba0jce+SYZ5w49OWIPWrT0pbOLFl700TTWSBmUQS8CQ9BDwVGdB58wiZKwwzpS8jjI3psiSJs/4iTj6ZDVOfEY2lyNHc0piCZOM6VljN8dNUOxKMkpOdePoALWdvCV5H7eVqNRSOQ6YTCeHZZZ/qDp5gGGwr2l8CYDWoz2AEjt2YwL/f1pw7vu9eDvw68O80VNeRjqgW0ZsT+qH2DncmNLIJJwSj9fWhv0nAQv01GDgQ+NMxvwzLUqfjO3XscM/lTciB8fdPWRQAwOZqXNvvtYDRlopL1GU3sDjfefm/6Z30bSH5InSqtTq67mSS/HkHwGSaJgeiNQ8lAqLvBt4m19m/e8WwaahD+2VWcSOwCLYLo2x81ogP1/92O7bf8kMnsMmEksLQf7bP1LV/Y7OyXm3Bsz2RoZrxnEEJHee80gS5/vPdWLYEH324AQYDhUC/q6UAdH/P9GDTYZZWBlZ+ADy514RUdL1mnAMzUm0sgvYXcTUkh+46deTdZh3EIeZOWJVzUsBLqK3jQD5oJmNnBCfi2z4gbja4PacfHXBwOnPsX85vAFm61sErWlU450zc/MGUie2nyMXg96PNvZ0DTONQhM/oe2W329pc7o8fSJEImY53u/536weIH9rBICVz7vxn328MKgpSylM2S85iwl44FXQK4RSgu5kHNIfBM3ChlEoYRlnKWAcXn/fogZBabh1CAZzNl8kA08IeFpfjD9a/4MTBxnQEeHf0QvvkzP1plt+S5P0E+LYRIsCP+172oTO4cc90CQhQAAj8rprsTAgG7Rifb96vRLWvjbct0fFW4lanSud5CYJV0fWhVY7rIGSh9q0ktUPkr4fXF2zqG/cG/ILGREpcOT7MnLSvngvNr7gPrdp+zlMlniXRuu0RLGWlKVrbA+1EHKrDo1gglop20SIqTU1V2N+xkejHM1cthaMkb3G6rzyFh+gC8ADRI4zt8iiKvObxWM9Lm2va49POeALGTWuKrNM2wwQSOQdEAZdtprmbxHfgJk9Aufs8IZE85Imo9pSnRk7veDKy+sGTkzc8ddLW9zRgba2JI0hqFwg9vyk/aP3atGg1iEVFQUmDJZSJTSmfId0kGewps/j1QNpR2tDXwgyB1apnTgZSKuKwBvVuLZOCM9oyjrT2ScXJNSxoF+JL0jNPdWrSvCPdtDWgYJJVKFd+Wctp0nZDvxivWCuo6WgN6UTy91OT01FQMfMpvSBOxzCcu0yIIOm0TcRmLI5FjpuzVj3QhmbS3mqonNHuJG8OaaGsUq6RHVFNo0UPidGkbRQpwUjjIjWkS9mEdC0sXA/R0BiCAoIZK3CudrA4y81u5y7EEgtA5hNBg9qSGN2chL8wl/EY+FTu4of6ag==) format("woff2");font-weight:400 800}
:root{--page:#FFFDFB;--soft:#F4F0EE;--card:#FFFFFF;--floating:#FFFFFF;--line:#E9E2DF;--control:#8B8086;--text:#231C22;--text-muted:#6B6169;--action:#231C22;--on-action:#FFFFFF;--problem:#B3261E;
--designer-ink:#B3195D;--designer-tint:#F58BD0;--product-ink:#A34A06;--product-tint:#FF8A5C;--foreman-ink:#7A5200;--foreman-tint:#FFC233;--bubble-mix:30%;
--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:20px;--s6:28px;--r-large:24px;--r-card:18px;--r-small:14px;--r-pill:22px;
--t-tiny:12px;--t-small:14px;--t-label:15px;--t-body:16px;--t-heading:18px;--t-figure:24px;
--shadow-floating:0 2px 10px #0000001f,0 1px 2px #0000001a;--scrim:#00000077}
[data-theme=dark]{--page:#151315;--soft:#262326;--card:#1F1C1F;--floating:#2C282C;--line:#3A353A;--control:#7D747A;--text:#F7F1F4;--text-muted:#ADA3AA;--action:#F7F1F4;--on-action:#231C22;--problem:#FF9B93;--designer-ink:#FF8DBD;--product-ink:#F7A75F;--foreman-ink:#FFC848;--bubble-mix:20%}
:root{--alarm:#FF9B93;--ink-alarm:#231C22}
*{box-sizing:border-box;margin:0}body{background:var(--page);color:var(--text);font:400 var(--t-body)/1.45 Nunito}
.pv{background:var(--page);
  padding:var(--s3) var(--s4) var(--s4);display:flex;flex-direction:column;gap:var(--s3)}
.pv *{transition:font-size .18s ease,padding .18s ease,stroke-width .18s ease,border-width .18s ease}
.pv-head{display:flex;align-items:center;gap:16px}
.pv-menu{position:relative;width:24px;height:24px;display:grid;place-items:center;flex:none}
.pv-menu svg{width:20px;height:20px;fill:none;stroke:var(--text);stroke-width:2.2;stroke-linecap:round}
.pv-badge{position:absolute;top:-5px;right:-6px;width:16px;height:16px;border-radius:var(--r-pill);
  background:var(--action);color:var(--on-action);font-size:10px;font-weight:800;display:grid;place-items:center}
.pv-title{font-size:17px;font-weight:800;line-height:1.2}
.pv-part{display:flex;flex-direction:column}
.pv-v{display:none}
[data-part-1="1"] .top-1,[data-part-1="2"] .top-2,[data-part-1="3"] .top-3,
[data-part-2="1"] .rest-1,[data-part-2="2"] .rest-2,[data-part-2="3"] .rest-3{display:block;animation:pv-in .18s ease-out both}
@keyframes pv-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}

.pv-card{background:var(--soft);border:1px solid var(--line);border-radius:var(--r-card);
  padding:var(--s3);display:flex;flex-direction:column;gap:var(--s2)}
.pv-card.alarm{background:var(--alarm);color:var(--ink-alarm);border:0}
.pv-line{font-size:var(--t-heading);font-weight:800;line-height:1.25}
.pv-sub{font-size:var(--t-small);line-height:1.45;color:var(--text-muted)}
.pv-btn{display:block;width:100%;height:42px;line-height:42px;text-align:center;
  border-radius:var(--r-small);background:var(--action);color:var(--on-action);
  font-size:var(--t-label);font-weight:700}
.pv-btn.dark{background:var(--ink-alarm);color:var(--alarm)}

.pv-ring{position:relative;width:96px;height:96px;margin:0 auto}
.pv-ring svg{width:100%;height:100%;display:block}
.pv-ring circle{fill:none;stroke-linecap:round;stroke-width:12}
.pv-ring .base{stroke:var(--control)}
.pv-ring .hot{stroke:var(--alarm)}
.pv-ring-num{position:absolute;inset:0;display:grid;place-items:center;font-size:var(--t-heading);font-weight:800}
.pv-ring-cap{font-size:var(--t-label);font-weight:700;line-height:1.25;text-align:center}

.pv-tiles{display:flex;gap:var(--s2)}
.pv-tile{flex:1;min-width:0;background:var(--card);border:1px solid var(--line);border-radius:var(--r-small);
  padding:var(--s2);display:flex;flex-direction:column;gap:var(--s1);overflow-wrap:break-word}
.pv-tile b{font-size:var(--t-small);font-weight:800;line-height:1.25}
.pv-tile span{font-size:var(--t-tiny);line-height:1.3;color:var(--text-muted)}
.pv-li{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s1);
  font-size:var(--t-label);line-height:1.3;border-top:1px solid var(--line)}
.pv-li:first-child{border-top:0}
.pv-li i{margin-left:auto;font-style:normal;font-size:var(--t-small);color:var(--text-muted)}
.pdot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--control)}
.pdot.open{background:none;border:1.5px solid var(--control)}
.pv-one{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s1);font-size:var(--t-label);font-weight:700}
.pv-one svg{margin-left:auto;width:18px;height:18px;fill:none;stroke:var(--text-muted);stroke-width:2.2;stroke-linecap:round}

/* mood: bold */
[data-part-3="2"] .pv-card{padding:var(--s4)}
[data-part-3="2"] .pv-line{font-size:var(--t-figure)}
[data-part-3="2"] .pv-sub{font-size:var(--t-body);color:var(--text)}
[data-part-3="2"] .pv-btn{height:46px;line-height:46px;font-size:var(--t-body)}
[data-part-3="2"] .pv-ring{width:112px;height:112px}
[data-part-3="2"] .pv-ring circle{stroke-width:13}
[data-part-3="2"] .pv-ring-num{font-size:var(--t-figure)}
[data-part-3="2"] .pv-ring-cap{font-size:var(--t-heading)}
[data-part-3="2"] .pv-tile{border-width:1.5px;border-color:var(--control);padding:var(--s3) var(--s2)}
[data-part-3="2"] .pv-tile b{font-size:var(--t-body)}
[data-part-3="2"] .pv-tile span{font-size:var(--t-small);font-weight:700;color:var(--text)}
[data-part-3="2"] .pv-li{font-size:var(--t-body);font-weight:700;padding:10px var(--s1)}
[data-part-3="2"] .pv-li i{font-size:var(--t-label);font-weight:700;color:var(--text)}
[data-part-3="2"] .pv-one{font-size:var(--t-heading);padding:10px var(--s1)}
@media (prefers-reduced-motion:reduce){.pv-v{animation:none!important}.pv *{transition:none}}
</style>
<div class="pv">
<div class="pv-head">
  <span class="pv-menu">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
    <span class="pv-badge">2</span>
  </span>
  <span class="pv-title">Work</span>
</div>

<div class="pv-part">
  <div class="pv-v top-1">
    <div class="pv-card">
      <p class="pv-line">Form trial needs a fix.</p>
      <p class="pv-sub">Everything else can wait.</p>
      <span class="pv-btn">Fix it</span>
    </div>
  </div>
  <div class="pv-v top-2">
    <div class="pv-card alarm">
      <p class="pv-line">An update fails its checks</p>
      <span class="pv-btn dark">Fix it</span>
    </div>
  </div>
  <div class="pv-v top-3">
    <div class="pv-card">
      <div class="pv-ring">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <g transform="rotate(-90 50 50)">
            <circle class="base" cx="50" cy="50" r="40" stroke-dasharray="40 22.83"/>
            <circle class="hot" cx="50" cy="50" r="40" stroke-dasharray="40 251.33"/>
          </g>
        </svg>
        <span class="pv-ring-num">3 of 4</span>
      </div>
      <p class="pv-ring-cap">projects are fine</p>
    </div>
  </div>
</div>

<div class="pv-part">
  <div class="pv-v rest-1">
    <div class="pv-tiles">
      <div class="pv-tile"><b>Rehearsal</b><span>2 updates</span></div>
      <div class="pv-tile"><b>Foreman</b><span>fine</span></div>
      <div class="pv-tile"><b>Foreman App</b><span>fine</span></div>
    </div>
  </div>
  <div class="pv-v rest-2">
    <div class="pv-list">
      <div class="pv-li"><span class="pdot open"></span>Rehearsal<i>2 updates</i></div>
      <div class="pv-li"><span class="pdot"></span>Foreman<i>fine</i></div>
      <div class="pv-li"><span class="pdot"></span>Foreman App<i>fine</i></div>
    </div>
  </div>
  <div class="pv-v rest-3">
    <div class="pv-one">
      <span class="pdot"></span>The other 3 are fine
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
    </div>
  </div>
</div>
    </div>
$page$::text
  )
), now()
from thread;
