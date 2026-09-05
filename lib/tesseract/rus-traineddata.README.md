# Russian OCR data

`lang/rus.traineddata.gz` contains the LSTM-only components of the locally installed upstream Tesseract Russian model, for `OEM.LSTM_ONLY` (1). No training documents or user files are included.

- Source: `/usr/share/tessdata/rus.traineddata`, upstream `tesseract-ocr/tessdata`.
- Version: `4.00.00alpha:rus:synth20170629:[1,36,0,1Ct3,3,16Mp3,3Lfys64Lfx96Lrx96Lfx512O1c1]`.
- License: Apache-2.0, same upstream license reproduced in `eng-traineddata.LICENSE`.
- Source SHA-256: `681be2c2bead1bc7bd235df88c44e8e60ae73ae866840c0ad4e3b4c247bd37c2`.
- Gzip SHA-256: `b65e92dcb299582bca369853cc279c3903b5319ac3f15862ee6cd961c9e3d2ba`.
- Size: 5,053,674 bytes unpacked; 2,658,779 bytes gzip.

Generated with `combine_tessdata -e` for components `lstm`, `lstm-punc-dawg`, `lstm-word-dawg`, `lstm-number-dawg`, `lstm-unicharset`, `lstm-recoder`, and `version`; recombined with `combine_tessdata`, then gzip-compressed. Legacy classifier components were omitted; LSTM components were not modified.
