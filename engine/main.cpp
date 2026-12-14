#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>

// OOP model: a garment is represented by its image dimensions.
class Clothing {
public:
    Clothing(int width, int height) : width_(width), height_(height) {}
    int width() const { return width_; }
    int height() const { return height_; }
private:
    int width_;
    int height_;
};

// OOP image-layout component. This demo estimates a torso region from
// the uploaded image dimensions. It is not a trained pose-estimation model.
class ImageProcessor {
public:
    static void calculateTorsoBox(int personW, int personH,
                                  const Clothing& garment,
                                  int& x, int& y, int& w, int& h) {
        if (personW <= 0 || personH <= 0) throw std::invalid_argument("Invalid image size");
        w = std::max(1, static_cast<int>(personW * 0.48));
        h = std::max(1, static_cast<int>(w * garment.height() / std::max(1, garment.width())));
        h = std::min(h, static_cast<int>(personH * 0.52));
        w = std::max(1, static_cast<int>(h * garment.width() / std::max(1, garment.height())));
        x = (personW - w) / 2;
        y = static_cast<int>(personH * 0.24);
        y = std::min(y, std::max(0, personH - h));
    }
};

// Main OOP workflow class.
class VirtualTryOn {
public:
    void run(int personW, int personH, const Clothing& clothing) const {
        int x = 0, y = 0, w = 0, h = 0;
        ImageProcessor::calculateTorsoBox(personW, personH, clothing, x, y, w, h);
        std::cout << x << " " << y << " " << w << " " << h << "\n";
    }
};

int main(int argc, char* argv[]) {
    try {
        if (argc != 5) {
            std::cerr << "Usage: tryon_engine person_width person_height garment_width garment_height\n";
            return 2;
        }
        int pw = std::stoi(argv[1]);
        int ph = std::stoi(argv[2]);
        Clothing clothing(std::stoi(argv[3]), std::stoi(argv[4]));
        VirtualTryOn app;
        app.run(pw, ph, clothing);
    } catch (const std::exception& e) {
        std::cerr << "Error: " << e.what() << "\n";
        return 1;
    }
    return 0;
}
